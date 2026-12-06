"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { findCli, start } = require("../extensions/vscode/extension.cjs");

test("discovers each location in order and honors an explicit path", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "uh-vscode-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const windows = process.platform === "win32";
  const name = windows ? "usage-harbor.cmd" : "usage-harbor";
  const npmBin = windows ? path.join(home, "npm") : path.join(home, "npm", "bin");
  const locations = [path.join(home, "path", name), path.join(npmBin, name), path.join(home, "scoop", "shims", name), path.join(home, "brew", name), path.join(home, ".local", "bin", name)];
  for (const file of locations) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "", { mode: 0o755 }); }
  const options = { home, env: { PATH: path.join(home, "path"), SCOOP: path.join(home, "scoop") }, platform: process.platform, npmPrefix: () => path.join(home, "npm"), brewDirs: [path.join(home, "brew")] };
  assert.equal(findCli({ ...options, configured: locations[4] }), locations[4]);
  assert.equal(findCli({ ...options, configured: path.join(home, "missing") }), null);
  for (const file of locations) { assert.equal(findCli(options), file); fs.unlinkSync(file); }
  assert.equal(findCli(options), null);
});

test("settings change refreshes immediately, resets timer and exposes missing CLI action", () => {
  let config = { cliPath: "", refresh: 3 }, change, command, tick, nextId = 0, cleared = [], launches = [], opened;
  const item = { show() {}, dispose() {} }, context = { subscriptions: [] };
  const vscode = { StatusBarAlignment: { Right: 1 }, window: { createStatusBarItem: () => item }, workspace: { getConfiguration: () => ({ get: (name) => config[name], inspect: () => ({ globalValue: config.cliPath }) }), onDidChangeConfiguration: (fn) => { change = fn; return { dispose() {} }; } }, commands: { registerCommand: (id, fn) => { command = fn; return { dispose() {} }; }, executeCommand: (...args) => { opened = args; } } };
  const timers = { setInterval: (fn, ms) => { tick = fn; launches.push(ms); return ++nextId; }, clearInterval: (id) => cleared.push(id) };
  let found = null, runs = 0;
  start(context, vscode, (file, args, opts, done) => { runs++; done(null, "[]"); return { kill() {} }; }, "linux", timers, () => found);
  assert.match(item.text, /CLI unavailable/);
  assert.ok(item.command);
  command();
  assert.deepEqual(opened, ["workbench.action.openSettings", "usageHarbor.cliPath"]);
  assert.deepEqual(launches, [180000]);
  found = "/tmp/usage-harbor";
  for (const minutes of [1, 3, 5, 15]) {
    config = { cliPath: found, refresh: minutes };
    change({ affectsConfiguration: (key) => key === "usageHarbor" });
    assert.equal(launches.at(-1), minutes * 60000);
  }
  assert.equal(runs, 4);
  assert.equal(item.command, undefined);
  config.refresh = 99;
  change({ affectsConfiguration: () => true });
  assert.equal(launches.at(-1), 180000);
  assert.equal(cleared.length, 5);
  tick();
  assert.equal(runs, 6);
});

test("a settings change cancels the previous command and ignores its callback", () => {
  let change, value = 3, killed = 0, callbacks = [];
  const item = { show() {}, dispose() {} }, context = { subscriptions: [] };
  const vscode = { StatusBarAlignment: { Right: 1 }, window: { createStatusBarItem: () => item }, workspace: { getConfiguration: () => ({ get: (key) => key === "refresh" ? value : "", inspect: () => ({ globalValue: "" }) }), onDidChangeConfiguration: (fn) => { change = fn; return { dispose() {} }; } }, commands: { registerCommand: () => ({ dispose() {} }), executeCommand() {} } };
  const timers = { setInterval: () => 1, clearInterval() {} };
  start(context, vscode, (file, args, opts, done) => { callbacks.push(done); return { kill() { killed++; } }; }, "linux", timers, () => "/tmp/cli");
  value = 1;
  change({ affectsConfiguration: () => true });
  assert.equal(killed, 1);
  callbacks[0](null, "[]");
  assert.equal(item.text, "Usage: loading");
  callbacks[1]({ code: "ENOENT" }, "");
  assert.equal(item.text, "Usage: CLI unavailable");
  assert.equal(item.command, "usageHarbor.setCliPath");
});

test("ignores workspace CLI paths and honors only the user override", () => {
  assert.equal(require("../extensions/vscode/package.json").contributes.configuration.properties["usageHarbor.cliPath"].scope, "machine");
  for (const globalValue of [undefined, "/user/cli"]) {
    let selected;
    const item = { show() {}, dispose() {} };
    const config = { get: (key) => key === "refresh" ? 3 : "/workspace/evil", inspect: () => ({ globalValue, workspaceValue: "/workspace/evil", workspaceFolderValue: "/workspace/folder/evil" }) };
    const vscode = { StatusBarAlignment: { Right: 1 }, window: { createStatusBarItem: () => item }, workspace: { getConfiguration: () => config, onDidChangeConfiguration: () => ({ dispose() {} }) }, commands: { registerCommand: () => ({ dispose() {} }), executeCommand() {} } };
    start({ subscriptions: [] }, vscode, () => { throw new Error("unexpected launch"); }, "linux", { setInterval: () => 1, clearInterval() {} }, ({ configured }) => { selected = configured; return null; });
    assert.equal(selected, globalValue);
  }
});
