"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { openLedger } = require("../desktop/ledger.cjs");

test("usage reports retain missing token counts across private model aggregation", t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-counts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const today = "2026-12-05", yesterday = "2026-12-04";
  const ledger = openLedger(join(dir, "usage.sqlite"));
  try { ledger.insert([
    { source: "codex", at: `${today}T08:00:00Z`, model: "/private/path", input: null, cached: 0, output: 3, knownCost: 1 },
    { source: "codex", at: `${today}T09:00:00Z`, model: "secret-prompt", input: 0, cached: null, output: null },
    { source: "codex", at: `${yesterday}T08:00:00Z`, model: null, input: 2, cached: null, output: null },
    { source: "codex", at: `${today}T10:00:00Z`, model: "Qwen/Qwen2-1.5B-Instruct", input: 0, cached: 0, output: 0, knownCost: 2 },
    { source: "codex", at: `${yesterday}T10:00:00Z`, model: "Qwen/Qwen2-1.5B-Instruct", input: null, cached: 1, output: 0, knownCost: 3 }
  ]); } finally { ledger.close(); }
  const messages = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: {} } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    ...["usage_today", "usage_range", "top_models"].map((name, i) => ({ jsonrpc: "2.0", id: i + 2, method: "tools/call", params: { name, arguments: i ? { since: yesterday, until: today } : {} } }))
  ];
  const child = `const NativeDate = Date;
    global.Date = class extends NativeDate {
      constructor(...args) { super(...(args.length ? args : ["2026-12-05T12:00:00Z"])); }
      static now() { return NativeDate.parse("2026-12-05T12:00:00Z"); }
    };
    const cli = process.argv[1];
    require(require("node:path").join(require("node:path").dirname(cli), "mcp.cjs")).serve();`;
  const result = spawnSync(process.execPath, ["-e", child, join(__dirname, "../cli/usage-harbor.cjs")], { input: messages.map(JSON.stringify).join("\n") + "\n", encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, TZ: "UTC", NODE_NO_WARNINGS: "1" } });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /private\/path|secret-prompt/);
  const [todayReport, rangeReport, modelReport] = result.stdout.trim().split("\n").slice(1).map(line => JSON.parse(JSON.parse(line).result.content[0].text));
  const todayUnknown = todayReport.rows.find(row => row.model === null);
  assert.deepEqual([todayUnknown.input, todayUnknown.cached, todayUnknown.output, todayUnknown.missingInput, todayUnknown.missingCached, todayUnknown.missingOutput, todayUnknown.cost, todayUnknown.unpriced, todayUnknown.partial], [0, 0, 3, 1, 1, 1, 1, 1, true]);
  const complete = todayReport.rows.find(row => row.model === "Qwen/Qwen2-1.5B-Instruct");
  assert.deepEqual([complete.input, complete.cached, complete.output], [0, 0, 0]);
  for (const key of ["missingInput", "missingCached", "missingOutput"]) assert.equal(Object.hasOwn(complete, key), false);
  const yesterdayUnknown = rangeReport.rows.find(row => row.model === null && row.day === yesterday);
  assert.deepEqual([yesterdayUnknown.missingInput, yesterdayUnknown.missingCached, yesterdayUnknown.missingOutput], [undefined, 1, 1]);
  const unknownTotal = modelReport.rows.find(row => row.model === null);
  assert.deepEqual([unknownTotal.input, unknownTotal.cached, unknownTotal.output, unknownTotal.missingInput, unknownTotal.missingCached, unknownTotal.missingOutput], [2, 0, 3, 1, 2, 2]);
  const knownTotal = modelReport.rows.find(row => row.model === "Qwen/Qwen2-1.5B-Instruct");
  assert.equal(knownTotal.missingInput, 1);
  assert.equal(Object.hasOwn(knownTotal, "missingCached"), false);
  assert.equal(Object.hasOwn(knownTotal, "missingOutput"), false);
});
