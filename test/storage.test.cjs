"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { openLedger, forecast, pareto } = require("../desktop/ledger.cjs");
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

test("pareto marks the smallest set reaching 80% of cost", () => {
  const rows = pareto([{ name: "a", cost: 70 }, { name: "b", cost: 15 }, { name: "c", cost: 10 }, { name: "d", cost: 5 }]);
  assert.deepEqual(rows.map(row => row.vital), [true, true, false, false]);
  assert.deepEqual(rows.map(row => row.cumulative), [0.7, 0.85, 0.95, 1]);
  assert.deepEqual(pareto([{ name: "zero", cost: 0 }]).map(row => row.vital), [false]);
});

test("forecast matches the Cantelli range and needs 56 days", () => {
  assert.equal(forecast(Array(55).fill(1)), null);
  // Expected values computed independently in Wolfram Language for Mod[i, 7], i = 0..55.
  const result = forecast(Array.from({ length: 56 }, (_, i) => i % 7));
  assert.equal(result.expected, 21);
  assert.equal(result.low, 0);
  assert.ok(Math.abs(result.high - 56.367165049468746) < 1e-9);
});

test("insights price caching, what-if and forecast gating from the ledger", t => {
  const temp = mkdtempSync(join(tmpdir(), "harbor-insights-"));
  const ledger = openLedger(join(temp, "usage.sqlite"));
  t.after(() => { ledger.close(); rmSync(temp, { force: true, recursive: true }); });
  const now = new Date("2026-11-29T12:00:00.000Z");
  const call = (at, client, model, input, cached, output) => ledger.record({ at, client, endpoint: "/v1/responses",
    model, status: 200, milliseconds: 5, input, cached, output, reasoning: null });
  call("2026-11-29T10:00:00.000Z", "codex", "big", 1_000_000, 500_000, 100_000);
  call("2026-11-29T11:00:00.000Z", "script", "small", 1_000_000, 0, 0);
  ledger.savePrice("big", 4, 1, 16);
  ledger.savePrice("small", 1, null, 2);
  let insights = ledger.report(now).insights;
  // big: 0.5M x $4 + 0.5M x $1 + 0.1M x $16 = 4.1. small: 1M x $1 = 1.
  assert.deepEqual(insights.models.map(row => [row.name, row.cost, row.vital]), [["big", 4.1, true], ["small", 1, false]]);
  assert.deepEqual(insights.clients.map(row => row.name), ["codex", "script"]);
  assert.equal(insights.cache.rate, 0.25);
  assert.equal(insights.cache.saved, 1.5);
  // Same big tokens at small prices: 0.5M x $1 + 0.5M x $1 + 0.1M x $2 = 1.2.
  assert.equal(insights.whatIf.model, "big");
  assert.deepEqual(insights.whatIf.alternatives.map(row => [row.model, Math.round(row.cost * 1e9) / 1e9]), [["small", 1.2]]);
  assert.equal(insights.forecast, null);
  assert.equal(insights.historyDays, 0);
  call("2026-10-01T09:00:00.000Z", "codex", "small", 1_000_000, 0, 0);
  insights = ledger.report(now).insights;
  assert.equal(insights.historyDays, 56);
  assert.equal(insights.forecast.expected, 0);
  call("2026-10-10T09:00:00.000Z", "codex", "small", 7_000_000, 0, 0);
  insights = ledger.report(now).insights;
  // The window is the 56 full UTC days Oct 4 to Nov 28. Oct 1 sets history only, Oct 10 adds $7, today is excluded.
  assert.ok(Math.abs(insights.forecast.expected - 7 * 7 / 56) < 1e-12);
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

test("forecast excludes unpriced history and pauses for missing costs in its window", () => {
  const ledger = openLedger(":memory:");
  try {
    const now = new Date("2026-11-29T12:00:00.000Z");
    const call = (at, endpoint, model, input, output) => ledger.record({
      at, client: "fixture", endpoint, model, status: 200, milliseconds: 5,
      input, output, cached: null, reasoning: null,
    });
    call("2026-10-01T00:00:00.000Z", "/v1/models", null, null, null);
    call("2026-10-01T10:00:00.000Z", "/v1/embeddings", "embed", 1_000_000, null);
    call("2026-11-28T10:00:00.000Z", "/v1/embeddings", "embed", 1_000_000, null);
    call("2026-11-28T11:00:00.000Z", "/v1/responses", "other", 1_000_000, 0);
    let insights = ledger.report(now).insights;
    assert.equal(insights.historyDays, 0);
    assert.equal(insights.forecast, null);
    ledger.savePrice("embed", 2, null, 0);
    insights = ledger.report(now).insights;
    assert.deepEqual(insights.models.map(row => [row.name, row.cost]), [["embed", 2]]);
    assert.equal(insights.historyDays, 56);
    assert.equal(insights.forecastUnpriced, 1);
    assert.equal(insights.forecast, null);
    ledger.savePrice("other", 6, null, 0);
    insights = ledger.report(now).insights;
    assert.equal(insights.forecastUnpriced, 0);
    assert.equal(insights.forecast.expected, 1);
  } finally {
    ledger.close();
  }
});

test("seven-day totals use the same UTC days as the OpenAI report", () => {
  const ledger = openLedger(":memory:");
  const now = new Date("2026-11-29T12:00:00.000Z");
  const call = at => ledger.record({ at, client: "codex", endpoint: "/v1/responses", model: "m", status: 200,
    milliseconds: 5, input: 10, cached: 0, output: 1, reasoning: null });
  // Inside a rolling 168 hours but before UTC midnight six days ago.
  call("2026-11-22T20:30:00.000Z");
  call("2026-11-23T00:00:00.000Z");
  call("2026-11-29T11:59:00.000Z");
  assert.equal(ledger.report(now).totals.requests, 2);
  ledger.close();
});

test("daily caps count priced spend over 24 hours and migrate old ledgers", t => {
  const temp = mkdtempSync(join(tmpdir(), "harbor-cap-"));
  const filename = join(temp, "usage.sqlite");
  // A ledger created before budgets existed has no daily_cap column.
  const { DatabaseSync } = require("node:sqlite");
  const old = new DatabaseSync(filename);
  old.exec("CREATE TABLE clients (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, digest TEXT NOT NULL UNIQUE)");
  old.close();
  const ledger = openLedger(filename);
  // Close before deleting: Windows cannot remove an open SQLite file, and after hooks run in order.
  t.after(() => { ledger.close(); rmSync(temp, { force: true, recursive: true }); });
  ledger.addClient("codex");
  const { id } = ledger.report().clients[0];
  assert.equal(ledger.budget("codex"), null);
  assert.throws(() => ledger.setCap(id, 0), /between \$0.01 and \$100,000/);
  assert.throws(() => ledger.setCap(id, Number.NaN), /between/);
  assert.throws(() => ledger.setCap(0, 5), /Unknown client/);
  ledger.setCap(id, 5);
  ledger.savePrice("m", 2, null, 8);
  const now = new Date("2026-11-30T12:00:00.000Z");
  const call = (at, model, input, output) => ledger.record({ at, client: "codex", endpoint: "/v1/responses", model,
    status: 200, milliseconds: 5, input, cached: 0, output, reasoning: null });
  call("2026-11-29T11:59:00.000Z", "m", 1_000_000, 1_000_000);
  call("2026-11-29T12:30:00.000Z", "m", 1_000_000, 0);
  call("2026-11-30T11:00:00.000Z", "m", 500_000, 0);
  call("2026-11-30T11:30:00.000Z", "unpriced", 10, 10);
  // Only the last two priced calls are inside 24 hours: $2 + $1.
  assert.deepEqual(ledger.budget("codex", now), { cap: 5, spent: 3, unpriced: 1 });
  assert.deepEqual(ledger.report(now).budgets, { codex: { cap: 5, spent: 3, unpriced: 1 } });
  ledger.setCap(id, null);
  assert.equal(ledger.budget("codex", now), null);
  assert.deepEqual(ledger.report(now).budgets, {});
});

test("budget checks reuse a client's sum within one second and refresh on changes", () => {
  const ledger = openLedger(":memory:");
  ledger.addClient("codex");
  const { id } = ledger.report().clients[0];
  ledger.setCap(id, 10);
  ledger.savePrice("m", 2, null, 0);
  const now = new Date("2026-11-30T12:00:00.000Z");
  const call = () => ledger.record({ at: now.toISOString(), client: "codex", endpoint: "/v1/responses", model: "m",
    status: 200, milliseconds: 5, input: 1_000_000, cached: 0, output: 0, reasoning: null });
  call();
  assert.equal(ledger.budget("codex", now).spent, 2);
  call();
  // Same second: the sum is reused, so the cap can act up to a second late.
  assert.equal(ledger.budget("codex", now).spent, 2);
  assert.equal(ledger.budget("codex", new Date(now.getTime() + 1000)).spent, 4);
  // A price or cap change takes effect at once.
  ledger.savePrice("m", 3, null, 0);
  assert.equal(ledger.budget("codex", new Date(now.getTime() + 1000)).spent, 6);
  ledger.setCap(id, 5);
  assert.equal(ledger.budget("codex", new Date(now.getTime() + 1000)).cap, 5);
  ledger.close();
});
