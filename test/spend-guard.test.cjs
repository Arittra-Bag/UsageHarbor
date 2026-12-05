"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const guard = require("../desktop/spend-guard.cjs");
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "warning-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const claudeDir = path.join(root, "config");
  const dataDir = path.join(root, "data");
  fs.mkdirSync(claudeDir);
  return { root, claudeDir, dataDir, executable: process.execPath, script: path.resolve(__dirname, "../desktop/spend-guard.cjs"), amount: 5, platform: "linux" };
}
test("install is idempotent and undo preserves other hooks and later changes", t => {
  const f = fixture(t);
  const settings = path.join(f.claudeDir, "settings.json");
  fs.writeFileSync(settings, JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Read", hooks: [{ type: "command", command: "printf other" }] }] }, theme: "light" }));
  guard.install(f);
  guard.install(f);
  const value = JSON.parse(fs.readFileSync(settings));
  assert.equal(value.hooks.PreToolUse.length, 2);
  assert.ok(fs.existsSync(settings + ".usage-harbor-spend-warning-backup"));
  value.theme = "dark";
  value.hooks.PreToolUse[1].hooks.push({ type: "command", command: "printf later" });
  fs.writeFileSync(settings, JSON.stringify(value));
  guard.uninstall(f);
  const restored = JSON.parse(fs.readFileSync(settings));
  assert.equal(restored.theme, "dark");
  assert.deepEqual(restored.hooks.PreToolUse.map(x => x.hooks[0].command), ["printf other", "printf later"]);
});
test("broken settings are untouched", t => {
  const f = fixture(t);
  const file = path.join(f.claudeDir, "settings.json");
  fs.writeFileSync(file, "{broken");
  assert.throws(() => guard.install(f), /not valid JSON/);
  assert.equal(fs.readFileSync(file, "utf8"), "{broken");
  assert.equal(fs.existsSync(f.dataDir), false);
});
test("warnings use only the matching folder and session and fail open", t => {
  const f = fixture(t);
  guard.install(f);
  const at = "2026-01-01T00:00:00.000Z";
  guard.record(f.dataDir, { folder: f.claudeDir, session: "sample-one", costUsd: 7, at });
  guard.record(f.dataDir, { folder: f.claudeDir, session: "sample-two", costUsd: 1, at });
  const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  const configData = JSON.parse(fs.readFileSync(config));
  assert.match(guard.warning(configData, { session_id: "sample-one" }), /7\.00/);
  assert.equal(guard.warning(configData, { session_id: "sample-two" }), null);
  assert.equal(guard.warning(configData, { session_id: "unknown" }), null);
  assert.equal(guard.warning({ ...configData, folder: "a".repeat(64) }, { session_id: "sample-one" }), null);
  const run = input => spawnSync(process.execPath, [f.script, config], { input, encoding: "utf8", env: { ...process.env, HOME: f.root, USERPROFILE: f.root } });
  assert.equal(JSON.parse(run('{"session_id":"sample-one"}').stdout).hookSpecificOutput.hookEventName, "PreToolUse");
  const bad = run("broken");
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, "");
});

test("installed shell command sends only a matching warning and succeeds when runtime is missing", t => {
  const f = fixture(t);
  guard.install(f);
  guard.record(f.dataDir, { folder: f.claudeDir, session: "sample", costUsd: 8, at: "2026-01-01T00:00:00.000Z" });
  const command = JSON.parse(fs.readFileSync(path.join(f.claudeDir, "settings.json"))).hooks.PreToolUse[0].hooks[0].command;
  const run = text => spawnSync("sh", ["-c", text], { input: '{"session_id":"sample"}', encoding: "utf8", env: { ...process.env, HOME: f.root, USERPROFILE: f.root } });
  assert.match(JSON.parse(run(command).stdout).hookSpecificOutput.additionalContext, /8\.00/);
  guard.install({ ...f, executable: path.join(f.root, "missing executable") });
  const missing = JSON.parse(fs.readFileSync(path.join(f.claudeDir, "settings.json"))).hooks.PreToolUse[0].hooks[0].command;
  assert.equal(run(missing).status, 0);
});

test("an older reading cannot replace a newer reading", t => {
  const f = fixture(t);
  guard.install(f);
  for (const [at, costUsd] of [["2026-01-02T00:00:00.000Z", 8], ["2026-01-01T00:00:00.000Z", 1]]) guard.record(f.dataDir, { folder: f.claudeDir, session: "sample", at, costUsd });
  const file = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  assert.match(guard.warning(JSON.parse(fs.readFileSync(file)), { session_id: "sample" }), /8\.00/);
});

test("undo restores untouched settings bytes or removes the file it created", t => {
  const f = fixture(t);
  const file = path.join(f.claudeDir, "settings.json");
  guard.install(f);
  guard.uninstall(f);
  assert.equal(fs.existsSync(file), false);
  const original = '{ "model": "sample", "number": 1.0 }';
  fs.writeFileSync(file, original);
  guard.install(f);
  guard.uninstall(f);
  assert.equal(fs.readFileSync(file, "utf8"), original);
});

test("Windows hook launcher uses a fail-open command accepted by both shells", t => {
  const f = fixture(t);
  guard.install({ ...f, platform: "win32" });
  const command = JSON.parse(fs.readFileSync(path.join(f.claudeDir, "settings.json"))).hooks.PreToolUse[0].hooks[0].command;
  assert.match(command, /^powershell .*; exit 0 # usage-harbor-spend-warning$/);
  assert.doesNotMatch(command, /\|\|/);
  assert.match(fs.readFileSync(path.join(f.dataDir, "spend-warning", "usage-harbor-spend-warning.ps1"), "utf8"), /exit 0/);
});
