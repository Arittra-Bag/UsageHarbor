"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { compare } = require("../desktop/model-compare.cjs");
const { loadCatalog, createPricer } = require("../desktop/pricing.cjs");

test("comparison prices each call with cache writes, reads and tiers", () => {
  const catalog = { models: { example: { input: 2, output: 4, cacheRead: 0.5, cacheWrite: 3, cacheWrite1h: 5, tiers: [{ above: 100, input: 4, output: 8 }] }, missing: { input: 2 } } };
  const rows = [{ input: 200, cached: 50, cacheWrite: 40, cacheWrite1h: 10, output: 20 }, { input: 20, cached: 10, output: 5 }];
  const results = compare(rows, catalog);
  assert.ok(Math.abs(results[0].cost - ((110 * 4 + 50 * 0.5 + 30 * 3 + 10 * 5 + 20 * 8) + (10 * 2 + 10 * 0.5 + 5 * 4)) / 1e6) < 1e-12);
  assert.equal(results[1].cost, null);
});

test("comparison covers the actual catalog and ignores recorded known cost", () => {
  const catalog = loadCatalog();
  const row = { input: 1000, cached: 200, output: 50, knownCost: 999 };
  const results = compare([row], catalog);
  assert.equal(results.length, Object.keys(catalog.models).length);
  const priced = results.find(item => item.cost !== null);
  assert.ok(priced);
  assert.equal(priced.cost, createPricer({ catalog })({ ...row, model: priced.model, knownCost: null }).cost);
});


test("ledger range supplies per-call cache data to the comparison", t => {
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
  const rows = ledger.comparisonRows("2026-01-02T00:00:00.000Z", "2026-01-03T00:00:00.000Z");
  assert.equal(rows.length, 1);
  const [result] = compare(rows, { models: { target: { input: 2, output: 4, cacheRead: 1, cacheWrite: 3, cacheWrite1h: 5 } } });
  assert.ok(Math.abs(result.cost - (30 * 2 + 50 + 10 * 3 + 10 * 5 + 10 * 4) / 1e6) < 1e-12);
});
