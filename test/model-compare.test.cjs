"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { compare, comparison } = require("../desktop/model-compare.cjs");
const { loadCatalog, createPricer } = require("../desktop/pricing.cjs");

test("comparison prices each call with cache writes, reads and tiers", async () => {
  const catalog = { models: { example: { input: 2, output: 4, cacheRead: 0.5, cacheWrite: 3, cacheWrite1h: 5, tiers: [{ above: 100, input: 4, output: 8 }] }, missing: { input: 2 } } };
  const rows = [{ input: 200, cached: 50, cacheWrite: 40, cacheWrite1h: 10, output: 20 }, { input: 20, cached: 10, output: 5 }];
  const results = await compare(rows, catalog);
  assert.ok(Math.abs(results[0].cost - ((110 * 4 + 50 * 0.5 + 30 * 3 + 10 * 5 + 20 * 8) + (10 * 2 + 10 * 0.5 + 5 * 4)) / 1e6) < 1e-12);
  assert.equal(results[1].cost, null);
});

test("comparison covers the actual catalog and ignores recorded known cost", async () => {
  const catalog = loadCatalog();
  const row = { input: 1000, cached: 200, output: 50, knownCost: 999 };
  const results = await compare([row], catalog);
  assert.equal(results.length, Object.keys(catalog.models).length);
  const priced = results.find(item => item.cost !== null);
  assert.ok(priced);
  assert.equal(priced.cost, createPricer({ catalog })({ ...row, model: priced.model, knownCost: null }).cost);
});


test("ledger range supplies per-call cache data to the comparison", async t => {
  const { mkdtempSync, rmSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { join } = require("node:path");
  const { openLedger } = require("../desktop/ledger.cjs");
  const folder = mkdtempSync(join(tmpdir(), "comparison-"));
  const ledger = openLedger(join(folder, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(folder, { recursive: true, force: true }); });
  ledger.insert([
    { source: "claude-code", extId: "one", at: "2026-01-02T00:00:00.000Z", model: "old", input: 100, cached: 50, cacheWrite: 20, cacheWrite1h: 10, output: 10 },
    { source: "claude-code", extId: "two", at: "2026-01-03T00:00:00.000Z", model: "old", input: 1000, output: 100 },
  ]);
  const rows = await ledger.comparisonRows("2026-01-02T00:00:00.000Z", "2026-01-03T00:00:00.000Z");
  assert.equal(rows.length, 1);
  const [result] = await compare(rows, { models: { target: { input: 2, output: 4, cacheRead: 1, cacheWrite: 3, cacheWrite1h: 5 } } });
  assert.ok(Math.abs(result.cost - (30 * 2 + 50 + 10 * 3 + 10 * 5 + 10 * 4) / 1e6) < 1e-12);
});


test("comparison validates ranges and counts ineligible rows", async () => {
  const rows = [{ input: 100, output: 10 }, { input: null, output: 10 }, { input: 20, output: 2, granularity: "session" }];
  const ledger = { comparisonRows: (start, end) => {
    assert.equal(start, "2026-01-01T00:00:00.000Z");
    assert.equal(end, "2026-01-08T00:00:00.000Z");
    return rows;
  }, prices: () => [] };
  const catalog = { models: { example: { input: 1, output: 1 } } };
  await assert.rejects(comparison("7", ledger, catalog), /Invalid comparison range/);
  await assert.rejects(comparison(365, ledger, catalog), /Invalid comparison range/);
  const result = await comparison(7, ledger, catalog, Date.parse("2026-01-08T00:00:00Z"));
  assert.equal(result.calls, 1);
  assert.equal(result.snapshots, 1);
  assert.equal(result.incomplete, 1);
  assert.ok(Math.abs(result.models[0].cost - 0.00011) < 1e-12);
});

test("the ledger read and full catalog comparison yield while still pending", async t => {
  const { mkdtempSync, rmSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { join } = require("node:path");
  const { openLedger } = require("../desktop/ledger.cjs");
  const folder = mkdtempSync(join(tmpdir(), "comparison-large-"));
  const ledger = openLedger(join(folder, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(folder, { recursive: true, force: true }); });
  ledger.insert(Array.from({ length: 10000 }, (_, i) => ({ source: "claude-code", extId: String(i),
    at: "2026-01-02T00:00:00.000Z", model: "old", input: 100, output: 10 })));
  let readDone = false;
  const reading = ledger.comparisonRows("2026-01-01T00:00:00.000Z", "2026-01-03T00:00:00.000Z").then(rows => { readDone = true; return rows; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(readDone, false, "database read must yield before it completes");
  const rows = await reading;
  assert.equal(rows.length, 10000);
  const catalog = loadCatalog();
  let done = false;
  const pending = compare(rows, catalog).then(result => { done = true; return result; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false, "pricing must yield before it completes");
  assert.equal((await pending).length, Object.keys(catalog.models).length);
});


test("a changed ledger discards a comparison rather than mixing batches", async t => {
  const { mkdtempSync, rmSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { join } = require("node:path");
  const { openLedger } = require("../desktop/ledger.cjs");
  const folder = mkdtempSync(join(tmpdir(), "comparison-change-"));
  const ledger = openLedger(join(folder, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(folder, { recursive: true, force: true }); });
  const row = (extId, at) => ({ source: "claude-code", extId, at, model: "old", input: 100, output: 10 });
  ledger.insert(Array.from({ length: 1200 }, (_, i) => row(String(i), "2026-01-02T00:00:00.000Z")));
  const pending = ledger.comparisonRows("2026-01-01T00:00:00.000Z", "2026-01-04T00:00:00.000Z");
  ledger.insert([row("before", "2026-01-01T12:00:00.000Z"), row("after", "2026-01-03T00:00:00.000Z")]);
  await assert.rejects(pending, /ledger changed.*try again/i);
});

test("a different connection changing the ledger also discards the comparison", async t => {
  const { mkdtempSync, rmSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { join } = require("node:path");
  const { openLedger } = require("../desktop/ledger.cjs");
  const folder = mkdtempSync(join(tmpdir(), "comparison-external-"));
  const file = join(folder, "ledger.sqlite");
  const ledger = openLedger(file);
  const other = openLedger(file);
  t.after(() => { other.close(); ledger.close(); rmSync(folder, { recursive: true, force: true }); });
  const row = (extId, at) => ({ source: "claude-code", extId, at, model: "old", input: 100, output: 10 });
  ledger.insert(Array.from({ length: 600 }, (_, i) => row(String(i), "2026-01-02T00:00:00.000Z")));
  const pending = ledger.comparisonRows("2026-01-01T00:00:00.000Z", "2026-01-04T00:00:00.000Z");
  other.insert([row("external", "2026-01-01T12:00:00.000Z")]);
  await assert.rejects(pending, /ledger changed.*try again/i);
});

test("comparison groups calls once while retaining tier and multiplier pricing", async () => {
  let reads = 0;
  const catalog = { models: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [String(i), {
    input: 2, output: 4, cacheRead: 1, cacheWrite: 3, cacheWrite1h: 5, fast: 2, us: 1.5,
    tiers: [{ above: 100, input: 8, output: 12 }],
  }])) };
  const plain = Array.from({ length: 100 }, (_, i) => ({ input: i % 2 ? 101 : 100, output: 10, cached: 20,
    cacheWrite: 30, cacheWrite1h: 10, speed: i % 3 ? "fast" : null, geo: i % 5 ? "us" : null }));
  const rows = plain.map(row => new Proxy(row, { get(target, key) { if (key === "input") reads++; return target[key]; } }));
  const results = await compare(rows, catalog);
  const price = createPricer({ catalog });
  const expected = plain.reduce((sum, row) => sum + price({ ...row, model: "0" }).cost, 0);
  assert.ok(Math.abs(results[0].cost - expected) < 1e-12);
  assert.ok(reads < rows.length * 10, `read each call ${reads} times`);
});

test("comparison reads current price overrides on every request", async () => {
  let overrides = [];
  const ledger = { comparisonRows: () => [{ input: 1000000, output: 0 }], prices: () => overrides };
  const catalog = { models: { example: { input: 2, output: 4 } } };
  assert.equal((await comparison(7, ledger, catalog)).models[0].cost, 2);
  overrides = [{ model: "example", input: 5, output: 4 }];
  assert.equal((await comparison(7, ledger, catalog)).models[0].cost, 5);
});

test("comparison accepts the ledger range list", async () => {
  const { RANGES } = require("../desktop/ledger.cjs");
  assert.deepEqual(RANGES, [1, 7, 30, 90]);
  const ledger = { comparisonRows: () => [], prices: () => [] };
  for (const range of RANGES) await comparison(range, ledger, { models: {} });
});
