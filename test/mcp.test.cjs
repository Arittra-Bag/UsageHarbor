"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { openLedger } = require("../desktop/ledger.cjs");
const cli = join(__dirname, "../cli/usage-harbor.cjs");
const request = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });
const initialize = request(1, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });
const initialized = { jsonrpc: "2.0", method: "notifications/initialized", params: { _meta: {} } };
function run(dir, messages) {
  const result = spawnSync(process.execPath, [cli, "mcp"], { input: messages.map(x => typeof x === "string" ? x : JSON.stringify(x)).join("\n") + "\n", encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, NODE_NO_WARNINGS: "1" } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim().split("\n").map(line => JSON.parse(line));
}
test("stdio lifecycle, tools and private fields", t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.insert([{ source: "codex", at: new Date().toISOString(), project: "/private/project", session: "secret-session", model: "Qwen/Qwen2-1.5B-Instruct", input: 100, cached: 20, output: 10, knownCost: 2 }, { source: "codex", at: new Date().toISOString(), model: "private@example.test", input: 1, knownCost: 1 }, { source: "codex", at: new Date().toISOString(), model: "Qwen/Qwen2.5-14B-Instruct", input: 2, knownCost: 3 }, { source: "codex", at: new Date().toISOString(), model: "secret-session-id", input: 1 }, { source: "codex", at: new Date().toISOString(), model: "/private/notes", input: 1 }, { source: "codex", at: new Date().toISOString(), model: "confidential-prompt", input: 1 }, { source: "codex", at: new Date().toISOString(), model: null, input: 2, output: 3 }]);
  ledger.upsertSeat({ seat: "private-seat", source: "codex", label: "private@example.test" });
  ledger.setLimit("codex", { at: new Date().toISOString(), seat: "private-seat", windows: [{ name: "5 hour", windowMinutes: 300, usedPercent: 40, resetsAt: new Date(Date.now() + 3600000).toISOString() }] });
  ledger.setLimit("copilot", { at: new Date().toISOString(), windows: [{ name: "premium requests", used: 10, entitlement: 50, unlimited: true, resetsAt: new Date(Date.now() + 3600000).toISOString() }] });
  ledger.setLimit("codex", { at: new Date().toISOString(), seat: "private-seat", windows: [{ name: "5 hour", windowMinutes: 300, usedPercent: 40, resetsAt: new Date(Date.now() + 3600000).toISOString() }, { name: "weekly", windowMinutes: 10080, usedPercent: 30, resetsAt: new Date(Date.now() + 3600000).toISOString() }] });
  ledger.close();
  const range = { since: "2020-01-01", until: "2099-12-31" };
  const calls = ["limits", "usage_today", "usage_range", "top_models"].map((name, i) => request(i + 3, "tools/call", { name, arguments: i < 2 ? {} : range, _meta: { trace: 1 } }));
  const responses = run(dir, [request(0, "tools/list", {}), initialize, initialized, request(2, "tools/list", { cursor: "next", _meta: { trace: 1 } }), ...calls]);
  assert.equal(responses[0].error.code, -32002);
  assert.equal(responses[1].result.protocolVersion, "2025-11-25");
  assert.deepEqual(responses[2].result.tools.map(x => x.name), ["limits", "usage_today", "usage_range", "top_models"]);
  const rows = responses.slice(3).map(x => JSON.parse(x.result.content[0].text));
  assert.equal(rows[0].find(x => x.window === "weekly").usedPercent, 30);
  assert.deepEqual([rows[0].find(x => x.window === "premium requests").used, rows[0].find(x => x.window === "premium requests").entitlement, rows[0].find(x => x.window === "premium requests").unlimited], [10, 50, true]);
  assert.equal(rows[1].rows.find(x => x.model === "Qwen/Qwen2-1.5B-Instruct").input, 100);
  assert.equal(rows[2].rows.length, 3);
  assert.equal(rows[2].unidentifiedModelRows, 5);
  assert.equal(rows[3].unidentifiedModelRows, 5);
  for (const report of rows.slice(1)) {
    const anonymous = report.rows.find(x => x.model === null);
    assert.deepEqual([anonymous.input, anonymous.output, anonymous.cost, anonymous.unpriced, anonymous.partial], [6, 3, 1, 4, true]);
    assert.equal(report.rows.reduce((sum, row) => sum + row.input, 0), 108);
    assert.equal(report.rows.reduce((sum, row) => sum + (row.cost ?? 0), 0), 6);
  }
  assert.equal(rows[3].rows.find(x => x.model === "Qwen/Qwen2-1.5B-Instruct").cost, 2);
  assert.equal(rows[3].rows.find(x => x.model === "Qwen/Qwen2.5-14B-Instruct").cost, 3);
  assert.doesNotMatch(JSON.stringify(responses), /private@example|private-seat|secret-session|private.project|private.notes|confidential-prompt/);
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


test("stdio stops reading while output is blocked", async () => {
  const { PassThrough, Writable } = require("node:stream");
  const { serve } = require("../cli/mcp.cjs");
  const input = new PassThrough();
  const callbacks = [];
  const output = new Writable({ highWaterMark: 1, write(chunk, encoding, callback) { callbacks.push(callback); } });
  serve(input, output);
  const id = "x".repeat(30000);
  input.end([initialize, initialized, ...Array.from({ length: 20 }, () => request(id, "ping", {}))].map(JSON.stringify).join("\n") + "\n");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(callbacks.length, 1);
  assert.ok(output.writableLength < 70000);
  for (let i = 0; i < 21; i++) {
    callbacks[i]();
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(callbacks.length, 21);
});

test("anonymous unpriced usage keeps its unknown cost", t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.insert([{ source: "codex", at: new Date().toISOString(), model: "private-prompt", input: 7, output: 4 }]);
  ledger.close();
  const range = { since: "2020-01-01", until: "2099-12-31" };
  const responses = run(dir, [initialize, initialized, request(2, "tools/call", { name: "usage_range", arguments: range }), request(3, "tools/call", { name: "top_models", arguments: range })]);
  for (const response of responses.slice(1)) {
    const report = JSON.parse(response.result.content[0].text);
    assert.equal(report.unidentifiedModelRows, 1);
    assert.deepEqual([report.rows[0].model, report.rows[0].input, report.rows[0].output, report.rows[0].cost, report.rows[0].unpriced, report.rows[0].partial], [null, 7, 4, null, 1, false]);
  }
  assert.doesNotMatch(JSON.stringify(responses), /private-prompt/);
});

test("initialization gates tools and ledger failures stay private", t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const invalid = request(0, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: {}, extra: true });
  const call = request(2, "tools/call", { name: "limits", arguments: {} });
  const rows = run(dir, [invalid, call, initialize, call, initialized, initialize, call]);
  assert.deepEqual(rows.slice(0, 2).map(row => row.error.code), [-32602, -32002]);
  assert.equal(rows[2].result.protocolVersion, "2025-11-25");
  assert.equal(rows[3].error.code, -32002);
  assert.equal(rows[4].error.code, -32602);
  assert.equal(rows[5].result.isError, true);
  assert.equal(rows[5].result.content[0].text, "Ledger not found.");
  assert.doesNotMatch(JSON.stringify(rows), /mcp-test-/);
});


test("blank lines are ignored", t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rows = run(dir, ["", "  \t\r", initialize]);
  assert.deepEqual(rows.map(row => row.id), [1]);
});

test("ping works before initialization and during initialization", t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rows = run(dir, [request(10, "ping", {}), initialize, request(11, "ping", {}), initialized, request(12, "ping", {})]);
  assert.deepEqual(rows.filter(row => row.id !== 1).map(row => row.result), [{}, {}, {}]);
});

test("invalid requests preserve valid ids and parse errors use null", t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rows = run(dir, [{ jsonrpc: "1.0", id: "request-id", method: "ping" }, { jsonrpc: "2.0", id: 0, method: 1 }, { jsonrpc: "2.0", id: {}, method: "ping" }, "{"]);
  assert.deepEqual(rows.map(row => [row.id, row.error.code]), [["request-id", -32600], [0, -32600], [null, -32600], [null, -32700]]);
});

test("initialize reports the package version", t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = 'require("./package.json").version = "9.8.7-test"; require("./cli/mcp.cjs").serve()';
  const result = spawnSync(process.execPath, ["-e", script], { cwd: join(__dirname, ".."), input: JSON.stringify(initialize) + "\n", encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, NODE_NO_WARNINGS: "1" } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).result.serverInfo.version, "9.8.7-test");
});

test("shares the CLI data directory and provider map", t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-shared-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.setLimit("codex", { at: new Date().toISOString(), windows: [{ name: "5 hour", windowMinutes: 300, usedPercent: 40, resetsAt: new Date(Date.now() + 3600000).toISOString() }] });
  ledger.close();
  const script = `const cli = require("./cli/usage-harbor.cjs"); cli.dataDirectory = () => process.env.TEST_DATA;
    const query = require("./desktop/query.cjs"), limits = query.limits, map = require("./desktop/sources.cjs").LIMIT_SOURCES;
    query.limits = (...args) => { const rows = limits(...args); Object.defineProperty(map, "synthetic", { value: "synthetic-source" }); Object.setPrototypeOf(map, { inherited: "inherited-source" }); return [...rows, { provider: "synthetic" }, { provider: "inherited" }]; };
    require("./cli/mcp.cjs").serve();`;
  const call = request(2, "tools/call", { name: "limits", arguments: {} });
  const result = spawnSync(process.execPath, ["-e", script], { cwd: join(__dirname, ".."), input: [initialize, initialized, call].map(JSON.stringify).join("\n") + "\n", encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, TEST_DATA: dir, USAGE_HARBOR_DATA: join(dir, "missing"), NODE_NO_WARNINGS: "1" } });
  assert.equal(result.status, 0, result.stderr);
  const rows = JSON.parse(JSON.parse(result.stdout.trim().split("\n")[1]).result.content[0].text);
  assert.deepEqual(rows.map(row => row.provider), ["codex", "synthetic", null]);
});

test("reports stored costs after a saved price override and reprice", t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-prices-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  const model = "Qwen/Qwen2-1.5B-Instruct";
  ledger.insert([{ source: "codex", at: new Date().toISOString(), model, input: 1000000, output: 0 }, { source: "codex", at: new Date().toISOString(), model: "secret-session-id", input: 1, output: 0 }]);
  ledger.savePrice(model, 7, null, 0);
  ledger.savePrice("secret-session-id", 2, null, 0);
  ledger.setPricer(require("../desktop/pricing.cjs").createPricer({ overrides: ledger.prices() }));
  ledger.reprice();
  ledger.close();
  const range = { since: "2020-01-01", until: "2099-12-31" };
  const before = readFileSync(join(dir, "usage.sqlite"));
  const responses = run(dir, [initialize, initialized, request(2, "tools/call", { name: "top_models", arguments: range })]);
  assert.equal(JSON.parse(responses[1].result.content[0].text).rows.find(row => row.model === model).cost, 7);
  assert.doesNotMatch(JSON.stringify(responses), /secret-session-id/);
  assert.deepEqual(readFileSync(join(dir, "usage.sqlite")), before);
});

test("returns plain errors for missing or outdated ledgers while keeping internal failures private", t => {
  const { writeFileSync } = require("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "mcp-errors-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const call = request(2, "tools/call", { name: "limits", arguments: {} });
  const missing = run(dir, [initialize, initialized, call]);
  assert.equal(missing[1].result.isError, true);
  assert.equal(missing[1].result.content[0].text, "Ledger not found.");

  writeFileSync(join(dir, "usage.sqlite"), "not-a-sqlite-file");
  const corrupt = run(dir, [initialize, initialized, call]);
  assert.equal(corrupt[1].result.isError, true);
  assert.equal(corrupt[1].result.content[0].text, "Unable to read the ledger.");
  assert.doesNotMatch(JSON.stringify(corrupt), /mcp-errors-/);

  const outdatedScript = `const query = require("./desktop/query.cjs");
    query.open = () => { throw new Error("Open Usage Harbor once to update its data."); };
    require("./cli/mcp.cjs").serve();`;
  const outdatedRes = spawnSync(process.execPath, ["-e", outdatedScript], {
    cwd: join(__dirname, ".."),
    input: [initialize, initialized, call].map(JSON.stringify).join("\n") + "\n",
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, NODE_NO_WARNINGS: "1" },
  });
  assert.equal(outdatedRes.status, 0, outdatedRes.stderr);
  const outdatedOut = outdatedRes.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(outdatedOut[1].result.isError, true);
  assert.equal(outdatedOut[1].result.content[0].text, "Open Usage Harbor once to update its data.");

  const secretScript = `const query = require("./desktop/query.cjs");
    query.open = () => { throw new Error("SQLITE_CANTOPEN: /Users/secret/path/usage.sqlite"); };
    require("./cli/mcp.cjs").serve();`;
  const secretRes = spawnSync(process.execPath, ["-e", secretScript], {
    cwd: join(__dirname, ".."),
    input: [initialize, initialized, call].map(JSON.stringify).join("\n") + "\n",
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, NODE_NO_WARNINGS: "1" },
  });
  assert.equal(secretRes.status, 0, secretRes.stderr);
  const secretOut = secretRes.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(secretOut[1].result.isError, true);
  assert.equal(secretOut[1].result.content[0].text, "Unable to read the ledger.");
  assert.doesNotMatch(secretRes.stdout, /\/Users\/secret/);
});

test("tool descriptions document null models and unidentifiedModelRows", t => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-docs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rows = run(dir, [initialize, initialized, request(2, "tools/list", {})]);
  const list = rows[1].result.tools;
  for (const name of ["usage_range", "top_models"]) {
    const tool = list.find(item => item.name === name);
    assert.match(tool.description, /bundled price list.*null.*unidentifiedModelRows/);
  }
});
