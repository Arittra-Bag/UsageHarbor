"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { openLedger } = require("../desktop/ledger.cjs");
const cli = join(__dirname, "../cli/usage-harbor.cjs");
const request = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });
const initialize = request(1, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });
const initialized = { jsonrpc: "2.0", method: "notifications/initialized" };
function run(dir, messages) {
  const result = spawnSync(process.execPath, [cli, "mcp"], { input: messages.map(x => typeof x === "string" ? x : JSON.stringify(x)).join("\n") + "\n", encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, NODE_NO_WARNINGS: "1" } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim().split("\n").map(line => JSON.parse(line));
}
test("stdio lifecycle, tools and private fields", t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.insert([{ source: "codex", at: new Date().toISOString(), project: "/private/project", session: "secret-session", model: "model-a", input: 100, cached: 20, output: 10, knownCost: 2 }, { source: "codex", at: new Date().toISOString(), model: "private@example.test", input: 1, knownCost: 1 }]);
  ledger.upsertSeat({ seat: "private-seat", source: "codex", label: "private@example.test" });
  ledger.setLimit("codex", { at: new Date().toISOString(), seat: "private-seat", windows: [{ name: "5 hour", windowMinutes: 300, usedPercent: 40, resetsAt: new Date(Date.now() + 3600000).toISOString() }] });
  ledger.close();
  const range = { since: "2020-01-01", until: "2099-12-31" };
  const calls = ["limits", "usage_today", "usage_range", "top_models"].map((name, i) => request(i + 3, "tools/call", { name, arguments: i < 2 ? {} : range }));
  const responses = run(dir, [request(0, "tools/list", {}), initialize, initialized, request(2, "tools/list", {}), ...calls]);
  assert.equal(responses[0].error.code, -32002);
  assert.equal(responses[1].result.protocolVersion, "2025-11-25");
  assert.deepEqual(responses[2].result.tools.map(x => x.name), ["limits", "usage_today", "usage_range", "top_models"]);
  const rows = responses.slice(3).map(x => JSON.parse(x.result.content[0].text));
  assert.equal(rows[0][0].usedPercent, 40);
  assert.equal(rows[1].find(x => x.model === "model-a").input, 100);
  assert.equal(rows[2].length, 2);
  assert.equal(rows[3].find(x => x.model === "model-a").cost, 2);
  assert.doesNotMatch(JSON.stringify(responses), /private@example|private-seat|secret-session|private.project/);
});
test("rejects invalid inputs and recovers after oversized lines", t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bad = [
    request(2, "tools/call", { name: "missing", arguments: {} }),
    request(3, "tools/call", { name: "limits", arguments: { path: "x" } }),
    request(4, "tools/call", { name: "usage_range", arguments: { since: "2026-02-30", until: "2026-03-01" } }),
    request(5, "tools/call", { name: "top_models", arguments: { since: "2026-03-01", until: "2026-02-01" } }),
    request(6, "tools/list", { extra: true }),
    "x".repeat(65537), "{", request(7, "ping", {})
  ];
  const rows = run(dir, [initialize, initialized, ...bad]);
  assert.deepEqual(rows.slice(1, 6).map(x => x.error.code), [-32602, -32602, -32602, -32602, -32602]);
  assert.deepEqual(rows.slice(6, 8).map(x => x.error.code), [-32600, -32700]);
  assert.deepEqual(rows[8].result, {});
});
