"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { openLedger } = require("../desktop/ledger.cjs");
const model = "Qwen/Qwen2-1.5B-Instruct";
const maximum = Number.MAX_SAFE_INTEGER;
function run(t, rows) {
  const dir = mkdtempSync(join(tmpdir(), "mcp-overflow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  try { ledger.insert(rows); } finally { ledger.close(); }
  const messages = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: {} } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    ...["usage_range", "top_models"].map((name, i) => ({ jsonrpc: "2.0", id: i + 2, method: "tools/call", params: { name, arguments: { since: "2026-12-04", until: "2026-12-05" } } }))
  ];
  const result = spawnSync(process.execPath, [join(__dirname, "../cli/usage-harbor.cjs"), "mcp"], { input: messages.map(JSON.stringify).join("\n") + "\n", encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, TZ: "UTC", NODE_NO_WARNINGS: "1" } });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /secret-prompt|private\/path|mcp-overflow-/);
  return result.stdout.trim().split("\n").slice(1).map(line => JSON.parse(line).result);
}
const row = (at, values) => ({ source: "codex", at, input: 0, cached: 0, output: 0, ...values });
const first = "2026-12-04T12:00:00Z", second = "2026-12-05T12:00:00Z";
function privateError(result) {
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "Unable to read the ledger.");
}
test("cross-day whole and component totals fail closed on overflow", t => {
  for (const field of ["input", "cached", "output", "cacheWrite", "cacheWrite1h", "reasoning"]) {
    const [range, top] = run(t, [row(first, { model, [field]: maximum }), row(second, { model, [field]: 1 })]);
    assert.notEqual(range.isError, true);
    privateError(top);
  }
});
test("anonymous same-day groups fail closed on overflow", t => {
  const [range, top] = run(t, [row(first, { model: "/private/path", input: maximum }), row(first, { model: "secret-prompt", input: 1 })]);
  privateError(range);
  privateError(top);
});
test("non-finite cross-day cost fails closed", t => {
  const [range, top] = run(t, [row(first, { model, knownCost: 1e308 }), row(second, { model, knownCost: 1e308 })]);
  assert.notEqual(range.isError, true);
  privateError(top);
});
test("maximum safe aggregate remains available", t => {
  const [range, top] = run(t, [row(first, { model, input: maximum - 1, cacheWrite: maximum - 1, knownCost: 1 }), row(second, { model, input: 1, cacheWrite: 1, knownCost: 2 })]);
  assert.notEqual(range.isError, true);
  const report = JSON.parse(top.content[0].text);
  assert.deepEqual([report.rows[0].input, report.rows[0].cacheWrite, report.rows[0].cost], [maximum, maximum, 3]);
});
