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
  const locations = [path.join(home, "path", name), path.join(npmBin, name), path.join(home, "nvm", name), path.join(home, ".npm-global", "bin", name), path.join(home, ".volta", "bin", name), path.join(home, "scoop", "shims", name), path.join(home, "brew", name), path.join(home, ".local", "bin", name)];
  for (const file of locations) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "", { mode: 0o755 }); }
  const options = { home, env: { PATH: path.join(home, "path"), SCOOP: path.join(home, "scoop"), npm_config_prefix: path.join(home, "npm"), NVM_BIN: path.join(home, "nvm") }, platform: process.platform, brewDirs: [path.join(home, "brew")] };
  assert.equal(findCli({ ...options, configured: locations.at(-1) }), locations.at(-1));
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

test("discovers Windows locations in order without running npm", () => {
  const vm = require("node:vm");
  const source = fs.readFileSync(path.join(__dirname, "../extensions/vscode/extension.cjs"), "utf8");
  const locations = ["C:\\path", "C:\\prefix", "C:\\appdata\\npm", "C:\\nvm", "C:\\home\\.npm-global\\bin", "C:\\home\\.volta\\bin", "C:\\scoop\\shims", "C:\\brew", "C:\\home\\.local\\bin"].map((dir) => `${dir}\\usage-harbor.cmd`);
  const files = new Set(locations);
  let subprocesses = 0;
  const fakeFs = { constants: fs.constants, accessSync(file) { if (!files.has(file)) throw new Error("missing"); }, statSync() { return { isFile: () => true }; } };
  const module = { exports: {} };
  vm.runInNewContext(source, { module, process, globalThis, require(name) {
    if (name === "node:fs") return fakeFs;
    if (name === "node:child_process") return { execFile() {}, execFileSync() { subprocesses++; throw new Error("unexpected subprocess"); } };
    if (name === "./limits.cjs") return {};
    return require(name);
  } });
  const options = { platform: "win32", home: "C:\\home", env: { PATH: "C:\\path", npm_config_prefix: "C:\\prefix", APPDATA: "C:\\appdata", NVM_BIN: "C:\\nvm", SCOOP: "C:\\scoop" }, brewDirs: ["C:\\brew"] };
  for (const file of locations) { assert.equal(module.exports.findCli(options), file); files.delete(file); }
  assert.equal(module.exports.findCli(options), null);
  assert.equal(subprocesses, 0);
  files.add("relative\\usage-harbor.cmd");
  assert.equal(module.exports.findCli({ ...options, configured: "relative\\usage-harbor.cmd" }), null);
  assert.equal(module.exports.findCli({ ...options, env: { PATH: "relative" } }), null);
});

test("does not probe Windows network share paths", () => {
  const vm = require("node:vm");
  const source = fs.readFileSync(path.join(__dirname, "../extensions/vscode/extension.cjs"), "utf8");
  const probes = [];
  const fakeFs = { constants: fs.constants, accessSync(file) { probes.push(file); if (file !== "\\\\?\\C:\\bin\\usage-harbor.exe") throw new Error("missing"); }, statSync() { return { isFile: () => true }; } };
  const module = { exports: {} };
  vm.runInNewContext(source, { module, process, globalThis, require(name) {
    if (name === "node:fs") return fakeFs;
    if (name === "./limits.cjs") return {};
    return require(name);
  } });
  for (const dir of ["\\\\server\\share", "//server/share", "\\\\?\\UNC\\server\\share", "\\\\.\\UNC\\server\\share"]) {
    const options = { platform: "win32", home: "C:\\home", env: { PATH: dir, npm_config_prefix: dir, APPDATA: dir, NVM_BIN: dir, SCOOP: dir }, brewDirs: [dir] };
    assert.equal(module.exports.findCli({ ...options, configured: `${dir}\\usage-harbor.cmd` }), null);
    assert.equal(module.exports.findCli(options), null);
    assert.equal(probes.some((file) => /^[\\/]{2}/.test(file)), false, dir);
  }
  assert.equal(module.exports.findCli({ platform: "win32", configured: "\\\\?\\C:\\bin\\usage-harbor.exe" }), "\\\\?\\C:\\bin\\usage-harbor.exe");
});
