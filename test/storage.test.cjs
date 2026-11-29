"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { openLedger } = require("../desktop/ledger.cjs");
const { openVault } = require("../desktop/vault.cjs");

test("ledger persists attributed metadata and revokes local tokens", t => {
  const temp = mkdtempSync(join(tmpdir(), "harbor-ledger-"));
  t.after(() => rmSync(temp, { force: true, recursive: true }));
  const filename = join(temp, "usage.sqlite");
  let ledger = openLedger(filename);
  const entry = ledger.addClient("fixture");
  assert.equal(ledger.lookupClient(entry.token), "fixture");
  assert.throws(() => ledger.addClient("fixture"), /already uses/);
  const at = "2026-11-29T12:00:00.000Z";
  ledger.record({ at, client: entry.name, endpoint: "/v1/responses", model: "fixture", status: 200,
    milliseconds: 11, input: null, cached: null, output: null, reasoning: null });
  ledger.close();
  ledger = openLedger(filename);
  const report = ledger.report(new Date(at));
  assert.equal(report.totals.requests, 1);
  assert.equal(report.totals.metered, 0);
  assert.equal(report.totals.input, null);
  assert.equal(report.calls[0].client, "fixture");
  ledger.removeClient(report.clients[0].id);
  assert.equal(ledger.lookupClient(entry.token), null);
  ledger.close();
  assert.equal(readFileSync(filename).includes(entry.token), false);
});

test("vault never stores unencrypted keys and rejects Linux's fallback", t => {
  const temp = mkdtempSync(join(tmpdir(), "harbor-vault-"));
  t.after(() => rmSync(temp, { force: true, recursive: true }));
  const filename = join(temp, "credentials.json");
  const key = "sk-" + "fixture_" + "a".repeat(20);
  const mock = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString(value) { assert.equal(value, key); return Buffer.from("encrypted"); },
    decryptString(value) { assert.equal(value.toString(), "encrypted"); return key; },
  };
  const vault = openVault(filename, mock, "linux");
  assert.deepEqual(vault.status(), { project: false, admin: false });
  assert.throws(() => vault.save("admin", key), /Admin API key/);
  vault.save("project", "\n" + key + " ");
  assert.equal(readFileSync(filename, "utf8").includes(key), false);
  assert.equal(vault.get("project"), key);
  const unavailable = openVault(filename, { ...mock, getSelectedStorageBackend: () => "basic_text" }, "linux");
  assert.equal(unavailable.ready(), false);
  assert.throws(() => unavailable.save("project", key), /credential store/);
  assert.throws(() => unavailable.get("project"), /credential store/);
});

test("ledger estimates cost from saved model prices", t => {
  const temp = mkdtempSync(join(tmpdir(), "harbor-price-"));
  const ledger = openLedger(join(temp, "usage.sqlite"));
  // Close before deleting: Windows cannot remove an open SQLite file, and after hooks run in order.
  t.after(() => { ledger.close(); rmSync(temp, { force: true, recursive: true }); });
  ledger.addClient("codex");
  ledger.addClient("idle");
  const at = "2026-11-29T12:00:00.000Z";
  const call = (model, input, cached, output) => ledger.record({ at, client: "codex", endpoint: "/v1/responses", model,
    status: 200, milliseconds: 5, input, cached, output, reasoning: null });
  call("priced", 1_000_000, 400_000, 100_000);
  call("fallback", 1_000_000, 500_000, 0);
  call("unpriced", 10, 0, 10);
  call("priced", null, null, null);
  ledger.savePrice("priced", 2, 0.5, 8);
  ledger.savePrice("fallback", 1, null, 4);
  const report = ledger.report(new Date(at));
  // 600k uncached x $2 + 400k cached x $0.50 + 100k output x $8, all per 1M tokens.
  assert.equal(report.calls.find(row => row.model === "priced" && row.input).cost, 1.2 + 0.2 + 0.8);
  assert.equal(report.calls.find(row => row.model === "fallback").cost, 1);
  assert.equal(report.calls.find(row => row.model === "unpriced").cost, null);
  assert.equal(report.totals.cost, 3.2);
  assert.equal(report.totals.unpriced, 1);
  assert.deepEqual(report.clients.map(client => [client.name, client.requests, client.cost]), [["codex", 4, 3.2], ["idle", 0, null]]);
  assert.deepEqual(report.prices.map(price => price.model), ["fallback", "priced", "unpriced"]);
  assert.throws(() => ledger.savePrice("priced", -1, null, 1), /between 0 and 10,000/);
  assert.throws(() => ledger.savePrice("priced", 1, null, Number.NaN), /between 0 and 10,000/);
  assert.throws(() => ledger.savePrice("bad model", 1, null, 1), /Unknown model/);
  ledger.savePrice("priced", null, null, null);
  assert.equal(ledger.report(new Date(at)).totals.cost, 1);
});

test("ledger prices historical input-only embeddings and keeps other missing usage unknown", () => {
  const ledger = openLedger(":memory:");
  try {
    ledger.addClient("script");
    const at = "2026-11-29T12:00:00.000Z";
    const call = (endpoint, input, output) => ledger.record({
      at, client: "script", endpoint, model: "fixture", status: 200, milliseconds: 5,
      input, output, cached: null, reasoning: null,
    });
    call("/v1/embeddings", 1_000_000, null);
    call("/v1/responses", 1_000_000, null);
    call("/v1/models/fixture", null, null);
    const now = new Date(at);
    assert.equal(ledger.report(now).totals.cost, null);
    ledger.savePrice("fixture", 2, null, 8);
    const { calls, clients, totals } = ledger.report(now);
    assert.equal(calls.find(row => row.endpoint === "/v1/embeddings").cost, 2);
    assert.equal(calls.find(row => row.endpoint === "/v1/responses").cost, null);
    assert.equal(totals.cost, 2);
    assert.equal(totals.unpriced, 1);
    assert.equal(clients[0].requests, totals.requests);
    assert.equal(clients[0].cost, totals.cost);
  } finally {
    ledger.close();
  }
});
