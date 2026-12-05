"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { openLedger } = require("../desktop/ledger.cjs");
const { comparisonForUi } = require("../desktop/model-compare.cjs");

test("desktop comparison excludes unknown cache data while retaining known zero and write splits", async t => {
  const folder = mkdtempSync(join(tmpdir(), "comparison-cache-"));
  const ledger = openLedger(join(folder, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(folder, { recursive: true, force: true }); });
  const base = { source: "claude-code", at: "2026-01-02T00:00:00.000Z", model: "fixture", input: 1000000, output: 0 };
  ledger.insert([
    { ...base, extId: "unknown-read", cached: null, cacheWrite: 0 },
    { ...base, extId: "unknown-write", cached: 0, cacheWrite: null },
    { ...base, extId: "unknown-split", cached: 0, cacheWrite: 100000, cacheWrite1h: null },
    { ...base, extId: "over-input", cached: 900000, cacheWrite: 200000, cacheWrite1h: 0 },
    { ...base, extId: "over-write", cached: 0, cacheWrite: 100000, cacheWrite1h: 200000 },
    { ...base, extId: "output-only", input: 0, output: 500000 },
    { ...base, extId: "contradictory-zero", input: 0, cached: 1, output: 0 },
    { ...base, extId: "zero-write", cached: 0, cacheWrite: 0, cacheWrite1h: null },
    { ...base, extId: "read", cached: 1000000, cacheWrite: 0, cacheWrite1h: 0 },
    { ...base, extId: "writes", cached: 0, cacheWrite: 1000000, cacheWrite1h: 250000 },
  ]);
  const catalog = { models: { target: { input: 10, output: 2, cacheRead: 1, cacheWrite: 20, cacheWrite1h: 30 } } };
  const result = await comparisonForUi(7, ledger, catalog, Date.parse("2026-01-03T00:00:00Z"));
  assert.equal(result.calls, 4);
  assert.equal(result.incomplete, 6);
  assert.equal(result.snapshots, 0);
  assert.equal(result.models[0].cost, 34.5);
  const vm = require("node:vm");
  const { page, APP } = require("./page.cjs");
  const stub = page();
  stub.harbor.modelComparison = async () => result;
  stub.get("comparison-range").value = "7";
  vm.runInNewContext(APP, stub.window);
  await stub.get("comparison-run").listeners.click[0]();
  const [coverage, scroll] = stub.get("comparison-results").children;
  assert.match(coverage.textContent, /4 eligible calls.*6 incomplete rows excluded/);
  assert.equal(scroll.children[0].children[1].children[0].children[1].textContent, "$34.50");
});

test("named desktop handler uses strict comparison and the window explains source estimates", () => {
  const main = readFileSync(join(__dirname, "../desktop/main.cjs"), "utf8");
  const html = readFileSync(join(__dirname, "../desktop/index.html"), "utf8");
  assert.match(main, /handler\("model-comparison", days => require\("\.\/model-compare\.cjs"\)\.comparisonForUi\(days, ledger, catalog\)\)/);
  assert.match(html, /Some sources may record unreported cache counts as zero, so these prices are estimates/);
});
