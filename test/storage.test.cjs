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
