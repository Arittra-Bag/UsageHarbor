"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { openLedger } = require("../desktop/ledger.cjs");
const { createPricer } = require("../desktop/pricing.cjs");

test("provider totals use stored prices and follow repricing", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "harbor-stored-cost-"));
  const file = join(dir, "ledger.sqlite");
  const ledger = openLedger(file);
  const db = new DatabaseSync(file, { readOnly: true });
  t.after(() => { db.close(); ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  ledger.setPricer(createPricer());
  const row = { source: "codex", at: "2026-11-30T12:00:00Z", model: "gpt-4o-mini", input: 1000000, cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: 1000000 };
  ledger.insert([{ ...row, extId: "one" }, { ...row, extId: "two", knownCost: 8 }, { ...row, extId: "unknown", model: "unknown-model" }]);
  const usage = () => ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).providerUsage.codex;
  const stored = () => db.prepare("SELECT sum(cost) AS cost FROM calls WHERE source = 'codex'").get().cost;
  assert.equal(usage().cost, stored());
  assert.equal(usage().unpriced, 1);
  const before = usage().cost;
  ledger.setPricer(createPricer({ overrides: [{ model: "gpt-4o-mini", input: 10, output: 20 }] }));
  ledger.reprice();
  assert.notEqual(usage().cost, before);
  assert.equal(usage().cost, stored());
  assert.equal(usage().unpriced, 1);
});


test("provider summary shows the known subtotal and unpriced call count", () => {
  const vm = require("node:vm");
  const { page, APP } = require("./page.cjs");
  const stub = page();
  vm.runInNewContext(APP, stub.window);
  stub.window.app.state = { accounts: [], limitSources: { codex: "fixture-source" }, providerUsage: { "fixture-source": { tokens: 100, cost: 1.25, unpriced: 2 } },
    limits: { codex: { kind: "actual", windows: [] } } };
  stub.window.app.render();
  const labels = stub.get("limit-list").children[0].children.map(node => String(node.textContent));
  assert.ok(labels.some(label => /Cost.*\$1.25.*2 calls have no price/.test(label)));
});

test("provider summaries and renderer share the ledger limit source mapping", t => {
  const { LIMIT_SOURCES } = require("../desktop/sources.cjs");
  assert.deepEqual(LIMIT_SOURCES, { claude: "claude-code", codex: "codex", copilot: "copilot" });
  const dir = fs.mkdtempSync(join(tmpdir(), "harbor-source-map-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  assert.deepEqual(ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).limitSources, LIMIT_SOURCES);
});

test("limit cards use only the source mapping in the report", () => {
  const vm = require("node:vm");
  const { page, APP } = require("./page.cjs");
  const stub = page();
  vm.runInNewContext(APP, stub.window);
  stub.window.app.state = { accounts: [], limitSources: null, limits: { codex: { kind: "actual", windows: [] } } };
  stub.window.app.render();
  assert.equal(stub.get("limit-list").children.length, 0);
});

test("plan spend uses the report's provider to source mapping", () => {
  const vm = require("node:vm");
  const { page, APP } = require("./page.cjs");
  const stub = page();
  vm.runInNewContext(APP, stub.window);
  stub.window.app.state = { accounts: [], limitSources: { codex: "fixture-source" }, planSources: { "fixture-provider": "fixture-source" },
    plans: { "fixture-provider": { monthly: 12 } }, limits: { codex: { kind: "actual", windows: [] } } };
  stub.window.app.render();
  const labels = stub.get("limit-list").children[0].children.map(node => String(node.textContent));
  assert.ok(labels.some(label => /Plan spend: \$12.00\/month/.test(label)));
});

test("seatless plan spend follows the shared provider and limit source maps", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "harbor-plan-map-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  const SUBSCRIPTION_SOURCES = ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).planSources;
  const original = { ...SUBSCRIPTION_SOURCES };
  Object.assign(SUBSCRIPTION_SOURCES, { anthropic: "codex", openai: "claude-code" });
  t.after(() => { ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); Object.assign(SUBSCRIPTION_SOURCES, original); });
  ledger.setPricer(createPricer());
  const seat = ledger.upsertSeat({ seat: "fixture-seat", source: "codex", account: "work" });
  const row = { source: "codex", at: "2026-11-30T12:00:00Z", model: "unknown-model", input: 1, output: 1, account: "work" };
  ledger.insert([{ ...row, extId: "with-seat", seat: "fixture-seat", knownCost: 2 }, { ...row, extId: "without-seat", knownCost: 3 }]);
  const accounts = ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).planAccounts;
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].provider, "anthropic");
  assert.equal(accounts[0].seat, seat);
  assert.equal(accounts[0].value, 5);
});

test("subscription source mapping comes from the shared source authority", () => {
  const { SOURCES } = require("../desktop/sources.cjs");
  assert.deepEqual(Object.fromEntries(SOURCES.filter(source => source.subscriptionProvider).map(source => [source.subscriptionProvider, source.id])),
    { anthropic: "claude-code", openai: "codex" });
});
