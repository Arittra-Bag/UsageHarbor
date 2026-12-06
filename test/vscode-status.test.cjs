"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseLimits, formatLimits } = require("../extensions/vscode/limits.cjs");

const now = Date.parse("2026-12-05T12:00:00Z");
const row = { unlimited: false, usedSince: false, kind: "actual", provider: "tool-a", account: "Work", window: "daily", usedPercent: 25, readAt: "2026-12-05T11:00:00Z", start: "2026-12-05T00:00:00Z", resetsAt: "2026-12-06T00:00:00Z" };

test("parses CLI arrays and rejects invalid responses", () => {
  assert.deepEqual(parseLimits(JSON.stringify([row])), [row]);
  for (const input of ["bad", "{}", "[null]", JSON.stringify([{ ...row, unlimited: "false" }]), JSON.stringify([{ ...row, usedPercent: "25" }]), JSON.stringify([{ ...row, usedSince: 1 }])]) assert.throws(() => parseLimits(input));
});
test("shows the tightest finite limit and its identity", () => {
  const result = formatLimits([row, { ...row, account: "Other", usedPercent: 87.5 }, { ...row, unlimited: true, usedPercent: 99 }], now);
  assert.equal(result.text, "Usage: 87.5%");
  assert.match(result.tooltip, /tool-a \/ Other \/ daily/);
  const over = parseLimits(JSON.stringify([row, { ...row, provider: "tool-b", usedPercent: 125.5 }]));
  assert.equal(formatLimits(over, now).text, "Usage: 125.5%");
});
test("distinguishes missing, unlimited, estimated and stale data", () => {
  assert.match(formatLimits([], now).text, /unavailable/);
  assert.equal(formatLimits([{ ...row, unlimited: true }], now).text, "Usage: unlimited");
  assert.equal(formatLimits([{ ...row, unlimited: true, usedSince: true }], now).text, "Usage: unlimited (stale)");
  assert.match(formatLimits([row, { ...row, usedPercent: 10, usedSince: true }], now).text, /stale/);
  assert.match(formatLimits([{ ...row, kind: "estimate", usedSince: true }, { ...row, usedPercent: null }], now).text, /estimate, stale, incomplete/);
  assert.match(formatLimits([{ ...row, readAt: "2026-12-03T00:00:00Z" }], now).text, /stale/);
  assert.match(formatLimits([{ ...row, resetsAt: "2026-12-05T11:30:00Z" }], now).text, /stale/);
  assert.match(formatLimits([{ usedPercent: null }], now).tooltip, /No usable/);
  assert.match(formatLimits(parseLimits(JSON.stringify([{ ...row, readAt: undefined }])), now).text, /freshness unknown/);
  assert.match(formatLimits([{ ...row, readAt: null }], now).text, /freshness unknown/);
  assert.match(formatLimits([{ ...row, readAt: "invalid" }], now).text, /freshness unknown/);
  for (const window of [{ start: null }, { resetsAt: null }, { start: "invalid" }, { start: row.resetsAt }]) {
    assert.match(formatLimits([{ ...row, ...window }], now).text, /freshness unknown/);
  }
  assert.match(formatLimits([{ ...row, unlimited: true, readAt: null }], now).text, /freshness unknown/);
});

const { start } = require("../extensions/vscode/extension.cjs");
function editor(item) {
  return { window: { createStatusBarItem: () => item }, StatusBarAlignment: { Right: 1 },
    workspace: { getConfiguration: () => ({ get: (key) => key === "refresh" ? 3 : "", inspect: () => ({ globalValue: "" }) }), onDidChangeConfiguration: () => ({ dispose() {} }) },
    commands: { registerCommand: () => ({ dispose() {} }), executeCommand() {} } };
}
test("activation launches a fixed command on each platform and handles refresh, errors and disposal", () => {
  for (const platform of ["win32", "darwin"]) {
    const calls = [], context = { subscriptions: [] };
    const item = { show() { this.shown = true; }, dispose() {} };
    const vscode = editor(item);
    let tick, cleared;
    const timers = { setInterval(fn, ms) { tick = fn; assert.equal(ms, 180000); return 7; }, clearInterval(id) { cleared = id; } };
    start(context, vscode, (...args) => { calls.push(args); return { kill() {} }; }, platform, timers, () => platform === "win32" ? "C:\\bin\\usage-harbor.cmd" : "/bin/usage-harbor", { SystemRoot: "C:\\Windows" });
    assert.equal(item.shown, true);
    assert.equal(item.text, "Usage: loading");
    assert.deepEqual(calls[0].slice(0, 3), platform === "win32"
      ? ["C:\\Windows\\System32\\cmd.exe", ["/d", "/s", "/c", '""C:\\bin\\usage-harbor.cmd" limits --json"'], { timeout: 30000, maxBuffer: 1048576, windowsVerbatimArguments: true, argv0: '"C:\\Windows\\System32\\cmd.exe"' }]
      : ["/bin/usage-harbor", ["limits", "--json"], { timeout: 30000, maxBuffer: 1048576 }]);
    tick();
    assert.equal(calls.length, 1);
    calls[0][3](null, JSON.stringify([row]));
    assert.match(item.text, /25%/);
    tick();
    calls[1][3](Object.assign(new Error("timed out"), { killed: true }), "");
    assert.equal(item.text, "Usage: unavailable");
    tick();
    calls[2][3](null, JSON.stringify([{ ...row, unlimited: "false" }]));
    assert.equal(item.text, "Usage: unavailable");
    tick();
    context.subscriptions[1].dispose();
    calls[3][3](null, JSON.stringify([row]));
    assert.equal(item.text, "Usage: unavailable");
    assert.equal(cleared, 7);
    tick();
    assert.equal(calls.length, 4);
  }
});

test("disposal kills a pending command and ignores its late callback", () => {
  const context = { subscriptions: [] };
  const item = { show() {}, dispose() {} };
  const vscode = editor(item);
  let callback, tick, cleared = 0, killed = 0, launches = 0;
  const timers = { setInterval(fn) { tick = fn; return 7; }, clearInterval(id) { assert.equal(id, 7); cleared++; } };
  start(context, vscode, (command, args, options, done) => {
    callback = done;
    launches++;
    return { kill() { killed++; } };
  }, "darwin", timers, () => "/bin/usage-harbor");
  context.subscriptions[1].dispose();
  assert.equal(killed, 1);
  assert.equal(cleared, 1);
  callback(null, JSON.stringify([row]));
  assert.equal(item.text, "Usage: loading");
  tick();
  assert.equal(launches, 1);
});

test("refuses relative and shell-injected CLI and interpreter paths", () => {
  for (const [cli, SystemRoot] of [["relative\\usage-harbor.cmd", "C:\\Windows"], ["\\bin\\usage-harbor.cmd", "C:\\Windows"], ["C:\\bin\\bad&name.cmd", "C:\\Windows"], ["C:\\bin\\usage-harbor.cmd", "relative"], ["C:\\bin\\usage-harbor.cmd", "C:\\bad&root"]]) {
    const item = { show() {}, dispose() {} };
    start({ subscriptions: [] }, editor(item), () => { throw new Error("unexpected launch"); }, "win32", { setInterval: () => 1, clearInterval() {} }, () => cli, { SystemRoot });
    assert.equal(item.text, "Usage: CLI unavailable");
  }
});
