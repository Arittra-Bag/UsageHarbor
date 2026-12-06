"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { openLedger } = require("../desktop/ledger.cjs");
const { comparisonForUi } = require("../desktop/model-compare.cjs");

const catalog = { models: { target: { provider: "test", mode: "chat", input: 10, output: 2, cacheRead: 1, cacheWrite: 20, cacheWrite1h: 30 } } };
const now = Date.parse("2026-01-03T00:00:00Z");

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "comparison-invalid-"));
  const file = join(dir, "ledger.sqlite");
  const ledger = openLedger(file);
  const writer = new DatabaseSync(file);
  t.after(() => { writer.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  return { ledger, writer };
}

const row = extId => ({ source: "claude-code", extId, at: "2026-01-02T00:00:00.000Z", model: "target", input: 100, output: 10, cached: 20, cacheWrite: 10, cacheWrite1h: 5 });

test("desktop comparison excludes negative and fractional stored token components", async t => {
  const { ledger, writer } = fixture(t);
  const columns = ["input", "output", "cached", "cache_write", "cache_write_1h"];
  ledger.insert([row("valid"), ...columns.flatMap(column => [row(column + "-negative"), row(column + "-fraction")])]);
  for (const column of columns) {
    writer.prepare(`UPDATE calls SET ${column} = ? WHERE ext_id = ?`).run(-1, column + "-negative");
    writer.prepare(`UPDATE calls SET ${column} = ? WHERE ext_id = ?`).run(0.5, column + "-fraction");
  }
  const result = await comparisonForUi(7, ledger, catalog, now);
  assert.equal(result.calls, 1);
  assert.equal(result.incomplete, 10);
  assert.ok(Math.abs(result.models[0].cost - 0.00099) < 1e-12);
});

test("desktop comparison reports oversized stored integers without rounding", async t => {
  const { ledger, writer } = fixture(t);
  ledger.insert([row("oversized")]);
  writer.exec("UPDATE calls SET input = 9007199254740992 WHERE ext_id = 'oversized'");
  await assert.rejects(comparisonForUi(7, ledger, catalog, now), { message: "A ledger value is too large to compare safely." });
});
