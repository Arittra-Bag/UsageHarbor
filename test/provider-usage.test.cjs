"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { providerUsage } = require("../desktop/provider-usage.cjs");
const vm = require("node:vm");
const { openLedger } = require("../desktop/ledger.cjs");
const { createPricer } = require("../desktop/pricing.cjs");
const { page, APP } = require("./page.cjs");

test("logged usage uses stored pricing including provider charges", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "harbor-provider-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  ledger.setPricer(createPricer());
  const row = { source: "copilot", extId: "fixture-1", at: "2026-11-30T12:00:00Z", model: "gpt-4o-mini", input: 1000000, cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: 1000000, knownCost: 8 };
  ledger.insert([row, row]);
  const usage = () => ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).providerUsage.copilot;
  assert.deepEqual(usage(), { tokens: 2000000, cost: 8, entries: 1, unpriced: 0 });
  ledger.insert([{ ...row, extId: "fixture-2", model: "fixture-unknown", knownCost: null }]);
  assert.deepEqual(usage(), { tokens: 4000000, cost: 8, entries: 2, unpriced: 1 });
  ledger.insert([{ ...row, extId: "fixture-3", input: null }]);
  assert.deepEqual(usage(), { tokens: null, cost: null, entries: 3, unpriced: 1 });
  ledger.insert([{ ...row, source: "codex", extId: null, knownCost: null }]);
  const ambiguous = ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).providerUsage.codex;
  assert.deepEqual(ambiguous, { tokens: null, cost: null, entries: 1, unpriced: 0 });
});

test("provider summary names the tightest account and never pools percentages", () => {
  const stub = page();
  vm.runInNewContext(APP, stub.window);
  const accounts = [{ id: "one", label: "One", kind: "codex", found: true, isDefault: true, seats: [{ seat: "one" }] },
    { id: "two", label: "Two", kind: "codex", found: true, seats: [{ seat: "two" }] }];
  const reading = (seat, usedPercent) => ({ seat, windows: [{ name: "5 hour", usedPercent, resetsAt: new Date(Date.now() + 7200000).toISOString(), runOutAt: new Date(Date.now() + 3600000).toISOString() }] });
  stub.window.app.state = { accounts, providerUsage: { codex: { tokens: 1200, cost: 1.25 } }, plans: { openai: { monthly: 20 } }, planAccounts: [{ provider: "openai", seat: "one", monthly: 10 }, { provider: "openai", seat: "two", monthly: 10 }],
    limits: { codex: { kind: "actual", windows: [], bySeat: [reading("one", 10), reading("two", 70)] } } };
  stub.window.app.render();
  const provider = stub.get("limit-list").children[0];
  const labels = provider.children.map(node => String(node.textContent));
  assert.ok(labels.some(label => /Tightest known: Two.*70% of limit used.*Runs out/.test(label)));
  const tokens = new Intl.NumberFormat().format(1200).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.ok(labels.some(label => new RegExp(`Logged tokens.*${tokens}.*Cost.*\\$1.25.*Plan spend.*\\$20.00\\/month`).test(label)));
  assert.ok(labels.some(label => /unreported cache counts as zero.*cost is an estimate/.test(label)));
  assert.ok(!labels.some(label => /pooled.*%|%.*pooled/i.test(label)));
  const textNodes = node => typeof node === "string" ? [node] : [node.textContent, ...node.children.flatMap(textNodes)];
  assert.equal(textNodes(provider).filter(text => typeof text === "string" && text.includes("70% used")).length, 1);
  assert.equal(provider.children.filter(node => node.className === "seat").length, 2);
  stub.window.app.state = { accounts, plans: { openai: { monthly: 20 } }, planAccounts: [{ provider: "openai", seat: "one", monthly: 10 }],
    limits: { codex: { kind: "actual", windows: [], bySeat: [reading("one", 10), reading("two", 70)] } } };
  stub.window.app.render();
  const incomplete = stub.get("limit-list").children[0].children.map(node => String(node.textContent));
  assert.ok(incomplete.some(label => /Plan spend: account prices incomplete/.test(label)));
});


test("a relay replacement or a reading without any usage makes totals unavailable", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "harbor-provider-relay-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  ledger.setPricer(createPricer());
  const row = { source: "claude-code", provider: "anthropic", extId: "fixture-replaced", at: "2026-11-30T12:00:00Z", model: "gpt-4o-mini", input: 100, output: 20 };
  const report = () => ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).providerUsage;
  ledger.insert([row, { ...row, extId: "fixture-kept" }]);
  ledger.insert([{ ...row, source: "codex", extId: "fixture-empty", input: null, output: null }]);
  assert.equal(report()["claude-code"].tokens, 240);
  assert.deepEqual(report().codex, { tokens: null, cost: null, entries: 1, unpriced: 1 });
  ledger.insert([{ ...row, source: "relay" }]);
  assert.deepEqual(report()["claude-code"], { tokens: null, cost: null, entries: 1, unpriced: 0 });
});

test("a Copilot session rollup cannot be priced as one model", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "harbor-provider-session-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  ledger.setPricer(createPricer());
  ledger.insert([{ source: "copilot", extId: "fixture-session", at: "2026-11-30T12:00:00Z", model: "gpt-4o-mini", input: 100, output: 20, granularity: "session" }]);
  const item = ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).providerUsage.copilot;
  assert.deepEqual(item, { tokens: 120, cost: null, entries: 1, unpriced: 1 });
});

test("an unseen second seat cannot be hidden by a single limit card", () => {
  const stub = page();
  vm.runInNewContext(APP, stub.window);
  const accounts = [{ id: "one", kind: "codex", found: true, isDefault: true, seats: [{ seat: "one" }, { seat: "two" }] }];
  const reading = { seat: "one", windows: [{ name: "5 hour", usedPercent: 10 }] };
  stub.window.app.state = { accounts, plans: { openai: { monthly: 20 } }, planAccounts: [{ provider: "openai", seat: "one", monthly: 10 }],
    limits: { codex: { kind: "actual", seat: "one", windows: reading.windows, bySeat: [reading] } } };
  stub.window.app.render();
  const labels = stub.get("limit-list").children[0].children.map(node => String(node.textContent));
  assert.ok(labels.some(label => /Plan spend: account prices incomplete/.test(label)));
  assert.ok(labels.some(label => /Some accounts have no current limit reading/.test(label)));
});


test("an unseated price for an old folder cannot stand for the current account", () => {
  const stub = page();
  vm.runInNewContext(APP, stub.window);
  const accounts = [{ id: "current", label: "Current", kind: "codex", found: true, isDefault: true, seats: [{ seat: "current" }] }];
  const reading = { seat: "current", windows: [{ name: "5 hour", usedPercent: 10 }] };
  const planAccounts = [{ provider: "openai", key: "openai:account:old", seat: null, monthly: 10 }];
  stub.window.app.state = { accounts, planAccounts, plans: { openai: { monthly: 20 } }, limits: { codex: { kind: "actual", seat: "current", windows: reading.windows, bySeat: [reading] } } };
  stub.window.app.render();
  let labels = stub.get("limit-list").children[0].children.map(node => String(node.textContent));
  assert.ok(labels.some(label => /Plan spend: account prices incomplete/.test(label)));
  planAccounts[0].monthly = null;
  stub.window.app.render();
  labels = stub.get("limit-list").children[0].children.map(node => String(node.textContent));
  assert.ok(labels.some(label => /Plan spend: account prices incomplete/.test(label)));
  planAccounts[0] = { provider: "openai", seat: "current", monthly: 10 };
  stub.window.app.render();
  labels = stub.get("limit-list").children[0].children.map(node => String(node.textContent));
  assert.ok(labels.some(label => /Plan spend: \$10\.00\/month/.test(label)));
});


test("stored pricing follows overrides and provider charges", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "harbor-provider-bundled-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const override = createPricer({ overrides: [{ model: "gpt-4o-mini", input: 10, output: 20 }] });
  ledger.setPricer(override);
  const row = { source: "codex", extId: "fixture-one", at: "2026-11-30T12:00:00Z", model: "gpt-4o-mini", input: 1000000, cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: 1000000 };
  ledger.insert([row, { ...row, extId: "fixture-two", knownCost: 99 }]);
  const usage = () => ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).providerUsage.codex;
  assert.deepEqual(usage(), { tokens: 4000000, cost: 129, entries: 2, unpriced: 0 });
  ledger.setPricer(createPricer());
  assert.deepEqual(usage(), { tokens: 4000000, cost: 129, entries: 2, unpriced: 0 });
  ledger.insert([{ ...row, extId: "fixture-free", model: "not-in-catalog:free" }]);
  assert.deepEqual(usage(), { tokens: 6000000, cost: 129, entries: 3, unpriced: 0 });
  ledger.insert([{ ...row, source: "claude-code", extId: "fixture-retired", model: "claude-opus-4" }]);
  const retired = ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).providerUsage["claude-code"];
  assert.deepEqual(retired, { tokens: 2000000, cost: 90, entries: 1, unpriced: 0 });
});

test("token totals with unsafe integers are unavailable", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "harbor-provider-overflow-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  ledger.setPricer(createPricer());
  ledger.insert([{ source: "codex", extId: "fixture-large", at: "2026-11-30T12:00:00Z", model: "gpt-4o-mini", input: Number.MAX_SAFE_INTEGER, output: 2 }]);
  const usage = ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).providerUsage;
  assert.deepEqual(usage.codex, { tokens: null, cost: null, entries: 1, unpriced: 0 });
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE calls (source TEXT, ext_id TEXT, model TEXT, input INTEGER, cached INTEGER, cache_write INTEGER,
    cache_write_1h INTEGER, output INTEGER, speed TEXT, geo TEXT, granularity TEXT, at TEXT, cost REAL)`);
  const insert = db.prepare("INSERT INTO calls VALUES (?, ?, ?, ?, 0, 0, 0, 0, NULL, NULL, NULL, ?, NULL)");
  insert.run("codex", "large", "gpt-4o-mini", Number.MAX_SAFE_INTEGER - 1, "2026-11-30T12:00:00.000Z");
  insert.run("codex", "small", "gpt-4o-mini", 2, "2026-11-30T12:00:00.000Z");
  insert.run("copilot", "negative", "gpt-4o-mini", -1, "2026-11-30T12:00:00.000Z");
  const combined = providerUsage(db, ["2026-11-30T00:00:00.000Z", "2026-12-01T00:00:00.000Z"]);
  assert.deepEqual(combined.codex, { tokens: null, cost: null, entries: 2, unpriced: 2 });
  assert.deepEqual(combined.copilot, { tokens: null, cost: null, entries: 1, unpriced: 1 });
});


test("stored costs include the results of component pricing", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "harbor-provider-components-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  ledger.setPricer(createPricer());
  const at = "2026-11-30T12:00:00Z";
  const usage = () => ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).providerUsage;
  ledger.insert([{ source: "codex", extId: "output-only", at, model: "gpt-4o-mini", input: 0, output: 2 }]);
  assert.equal(usage().codex.cost, 0.0000012);
  ledger.insert([{ source: "codex", extId: "inconsistent-cache", at, model: "gpt-4o-mini", input: 100, cached: 100, cacheWrite: 1, cacheWrite1h: 0, output: 2 }]);
  assert.equal(usage().codex.cost, 0.00001005);
  ledger.insert([{ source: "copilot", extId: "unknown-cache", at, model: "gpt-4o-mini", input: 100, output: 2 }]);
  assert.equal(usage().copilot.tokens, 102);
  assert.equal(usage().copilot.cost, 0.0000162);
  ledger.insert([{ source: "claude-code", extId: "unknown-write-price", at, model: "gpt-4o-mini", input: 100, cached: 0, cacheWrite: 10, cacheWrite1h: 0, output: 2 }]);
  assert.equal(usage()["claude-code"].tokens, 102);
  assert.equal(usage()["claude-code"].cost, 0.0000162);
});


test("cached provider totals respect writes, time boundaries and range changes", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "harbor-provider-cache-"));
  const file = join(dir, "cache.sqlite");
  const db = new DatabaseSync(file);
  const other = new DatabaseSync(file);
  t.after(() => { other.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  db.exec(`CREATE TABLE calls (source TEXT, ext_id TEXT, model TEXT, input INTEGER, cached INTEGER, cache_write INTEGER,
    cache_write_1h INTEGER, output INTEGER, speed TEXT, geo TEXT, granularity TEXT, at TEXT, cost REAL)`);
  const insert = db.prepare("INSERT INTO calls VALUES (?, ?, ?, ?, 0, 0, 0, 0, NULL, NULL, NULL, ?, NULL)");
  insert.run("codex", "one", "gpt-4o-mini", 10, "2026-11-30T12:00:00.000Z");
  insert.run("codex", "future", "gpt-4o-mini", 20, "2026-11-30T14:00:00.000Z");
  const start = "2026-11-30T00:00:00.000Z";
  const first = providerUsage(db, [start, "2026-11-30T13:00:00.000Z"]);
  assert.equal(first.codex.tokens, 10);
  first.codex.tokens = 999;
  assert.equal(providerUsage(db, [start, "2026-11-30T13:30:00.000Z"]).codex.tokens, 10);
  assert.equal(providerUsage(db, [start, "2026-11-30T14:00:00.000Z"]).codex.tokens, 30);
  assert.equal(providerUsage(db, [start, "2026-11-30T13:00:00.000Z"]).codex.tokens, 10);
  assert.equal(providerUsage(db, ["2026-11-30T12:30:00.000Z", "2026-11-30T14:00:00.000Z"]).codex.tokens, 20);
  other.prepare("UPDATE calls SET input = 15 WHERE ext_id = 'one'").run();
  assert.equal(providerUsage(db, [start, "2026-11-30T13:00:00.000Z"]).codex.tokens, 15);
  db.prepare("UPDATE calls SET input = 16 WHERE ext_id = 'one'").run();
  assert.equal(providerUsage(db, [start, "2026-11-30T13:00:00.000Z"]).codex.tokens, 16);
  db.prepare("INSERT INTO calls VALUES ('relay', 'relay', 'gpt-4o-mini', 1, 0, 0, 0, 0, NULL, NULL, NULL, ?, NULL)").run("2026-11-30T12:30:00.000Z");
  assert.equal(providerUsage(db, [start, "2026-11-30T13:00:00.000Z"]).codex.tokens, null);
});


test("provider totals retain stored speed and location prices", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "harbor-provider-multiplier-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  // Distinct multipliers, so a stored cost at the base price would fail.
  ledger.setPricer(createPricer({ catalog: { models: { "fixture-model": { input: 1, output: 1, fast: 2, us: 3 } } } }));
  const row = { at: "2026-11-30T12:00:00Z", model: "fixture-model", input: 1000000, cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0 };
  ledger.insert([{ ...row, source: "codex", extId: "fast", speed: "fast" }, { ...row, source: "claude-code", extId: "us", geo: "us" }]);
  const usage = ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).providerUsage;
  assert.equal(usage.codex.cost, 2);
  assert.equal(usage["claude-code"].cost, 3);
});
