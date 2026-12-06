"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { openLedger } = require("../desktop/ledger.cjs");

test("component subtotals survive anonymous usage aggregation without inventing tokens", t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-components-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  try { ledger.insert([
    { source: "codex", at: "2026-12-05T08:00:00Z", model: "/private/path", cacheWrite: 11 },
    { source: "codex", at: "2026-12-05T09:00:00Z", model: "secret-prompt", cacheWrite1h: 17 },
    { source: "codex", at: "2026-12-05T10:00:00Z", model: "hidden-session", reasoning: 13 },
    { source: "codex", at: "2026-12-05T11:00:00Z", model: "unknown-read", cached: 7 },
    { source: "codex", at: "2026-12-05T12:00:00Z", model: "unknown-mixed", input: 2, cached: 0, output: 3, cacheWrite: 5, reasoning: 9, knownCost: 1 },
    { source: "codex", at: "2026-12-05T13:00:00Z", model: "unknown-zero", input: 0, cached: 0, output: 0, cacheWrite: 0, cacheWrite1h: 0, reasoning: 0 },
    { source: "codex", at: "2026-12-04T08:00:00Z", model: "unknown-previous", input: 0, cached: 0, cacheWrite: 4 },
    { source: "codex", at: "2026-12-05T14:00:00Z", model: "Qwen/Qwen2-1.5B-Instruct", input: 0, cached: 0, output: 0, cacheWrite: 0, cacheWrite1h: 0, reasoning: 0, knownCost: 2 },
    { source: "codex", at: "2026-12-04T14:00:00Z", model: "Qwen/Qwen2-1.5B-Instruct", input: 1, cached: 0, output: 0, cacheWrite1h: 3, knownCost: 1 }
  ]); } finally { ledger.close(); }
  const requests = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: {} } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    ...["usage_today", "usage_range", "top_models"].map((name, i) => ({ jsonrpc: "2.0", id: i + 2, method: "tools/call", params: { name, arguments: i ? { since: "2026-12-04", until: "2026-12-05" } : {} } }))
  ];
  const child = `const NativeDate = Date;
    global.Date = class extends NativeDate {
      constructor(...args) { super(...(args.length ? args : ["2026-12-05T12:00:00Z"])); }
      static now() { return NativeDate.parse("2026-12-05T12:00:00Z"); }
    };
    const cli = process.argv[1];
    require(require("node:path").join(require("node:path").dirname(cli), "mcp.cjs")).serve();`;
  const result = spawnSync(process.execPath, ["-e", child, join(__dirname, "../cli/usage-harbor.cjs")], { input: requests.map(JSON.stringify).join("\n") + "\n", encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, TZ: "UTC", NODE_NO_WARNINGS: "1" } });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /private\/path|secret-prompt|hidden-session|unknown-/);
  const [today, range, models] = result.stdout.trim().split("\n").slice(1).map(line => JSON.parse(JSON.parse(line).result.content[0].text));
  const current = today.rows.find(row => row.model === null);
  assert.deepEqual([current.input, current.cached, current.output, current.cacheWrite, current.cacheWrite1h, current.reasoning], [2, 7, 3, 16, 17, 22]);
  assert.deepEqual([current.missingInput, current.missingCached, current.missingOutput, current.cost, current.unpriced, current.partial], [4, 3, 4, 1, 5, true]);
  const previous = range.rows.find(row => row.model === null && row.day === "2026-12-04");
  assert.deepEqual([previous.input, previous.output, previous.cacheWrite, previous.missingOutput], [0, 0, 4, 1]);
  const total = models.rows.find(row => row.model === null);
  assert.deepEqual([total.input, total.cached, total.output, total.cacheWrite, total.cacheWrite1h, total.reasoning], [2, 7, 3, 20, 17, 22]);
  assert.deepEqual([total.missingInput, total.missingOutput], [4, 5]);
  const knownTotal = models.rows.find(row => row.model === "Qwen/Qwen2-1.5B-Instruct");
  assert.deepEqual([knownTotal.input, knownTotal.output, knownTotal.cacheWrite1h], [1, 0, 3]);
  const zero = today.rows.find(row => row.model === "Qwen/Qwen2-1.5B-Instruct");
  assert.deepEqual([zero.input, zero.cached, zero.output], [0, 0, 0]);
  for (const key of ["cacheWrite", "cacheWrite1h", "reasoning", "missingInput", "missingOutput"]) assert.equal(Object.hasOwn(zero, key), false);
});
