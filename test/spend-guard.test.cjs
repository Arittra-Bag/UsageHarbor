"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const guard = require("../desktop/spend-guard.cjs");
const posix = { skip: process.platform === "win32" && "POSIX script" };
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
  assert.equal(value.hooks.PreToolUse.length, 1);
  assert.equal(value.hooks.PostToolUse.length, 1);
  assert.equal(value.hooks.PostToolUseFailure.length, 1);
  assert.ok(fs.existsSync(settings + ".usage-harbor-spend-warning-backup"));
  value.theme = "dark";
  value.hooks.PostToolUse[0].hooks.push({ type: "command", command: "printf later" });
  fs.writeFileSync(settings, JSON.stringify(value));
  guard.uninstall(f);
  const restored = JSON.parse(fs.readFileSync(settings));
  assert.equal(restored.theme, "dark");
  assert.deepEqual(restored.hooks.PreToolUse.map(x => x.hooks[0].command), ["printf other"]);
  assert.deepEqual(restored.hooks.PostToolUse.map(x => x.hooks[0].command), ["printf later"]);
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
  assert.equal(JSON.parse(run('{"session_id":"sample-one"}').stdout).hookSpecificOutput.hookEventName, "PostToolUse");
  const bad = run("broken");
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, "");
});

test("installed shell command sends only a matching warning and succeeds when runtime is missing", posix, t => {
  const f = fixture(t);
  guard.install(f);
  guard.record(f.dataDir, { folder: f.claudeDir, session: "sample", costUsd: 8, at: "2026-01-01T00:00:00.000Z" });
  const command = JSON.parse(fs.readFileSync(path.join(f.claudeDir, "settings.json"))).hooks.PostToolUse[0].hooks[0].command;
  const run = text => spawnSync("sh", ["-c", text], { input: '{"session_id":"sample"}', encoding: "utf8", env: { ...process.env, HOME: f.root, USERPROFILE: f.root } });
  assert.match(JSON.parse(run(command).stdout).hookSpecificOutput.additionalContext, /8\.00/);
  guard.install({ ...f, executable: path.join(f.root, "missing executable") });
  const missing = JSON.parse(fs.readFileSync(path.join(f.claudeDir, "settings.json"))).hooks.PostToolUse[0].hooks[0].command;
  // A new reading leaves a notice pending, so the command really tries the missing app.
  guard.record(f.dataDir, { folder: f.claudeDir, session: "sample", costUsd: 9, at: "2026-01-01T00:01:00.000Z" });
  guard.record(f.dataDir, { folder: f.claudeDir, session: "other", costUsd: 9, at: "2026-01-01T00:01:00.000Z" });
  const quiet = run(missing);
  assert.equal(quiet.status, 0);
  assert.equal(quiet.stderr, "");
});

test("the post-tool notice is sent once per session and the app starts only while one is pending", posix, t => {
  const f = fixture(t);
  guard.install(f);
  const command = JSON.parse(fs.readFileSync(path.join(f.claudeDir, "settings.json"))).hooks.PostToolUse[0].hooks[0].command;
  const run = session => spawnSync("sh", ["-c", command], { input: JSON.stringify({ session_id: session }), encoding: "utf8", env: { ...process.env, HOME: f.root, USERPROFILE: f.root } });
  const at = "2026-01-01T00:00:00.000Z";
  const samples = fs.readdirSync(path.join(f.dataDir, "spend-warning")).find(name => name.startsWith("samples-"));
  const pending = () => fs.readdirSync(path.join(f.dataDir, "spend-warning", samples)).filter(name => name.endsWith(".pending"));
  guard.record(f.dataDir, { folder: f.claudeDir, session: "below", costUsd: 1, at });
  assert.deepEqual(pending(), []);
  // The glob test runs in sh, so a hook shell that fails on an unmatched glob still exits 0 quietly.
  for (const shell of ["sh", "zsh"]) {
    const quiet = spawnSync(shell, ["-c", command], { input: "{}", encoding: "utf8" });
    if (quiet.error?.code === "ENOENT") continue;
    assert.deepEqual([quiet.status, quiet.stdout, quiet.stderr], [0, "", ""]);
  }
  guard.record(f.dataDir, { folder: f.claudeDir, session: "one", costUsd: 8, at });
  guard.record(f.dataDir, { folder: f.claudeDir, session: "two", costUsd: 9, at });
  assert.equal(pending().length, 2);
  assert.match(JSON.parse(run("one").stdout).systemMessage, /8\.00/);
  const again = run("one");
  assert.equal(again.status, 0);
  assert.equal(again.stdout, "");
  guard.record(f.dataDir, { folder: f.claudeDir, session: "one", costUsd: 10, at: "2026-01-01T00:01:00.000Z" });
  assert.equal(pending().length, 1);
  assert.match(JSON.parse(run("two").stdout).systemMessage, /9\.00/);
  assert.equal(run("two").stdout, "");
  assert.deepEqual(pending(), []);
  // A higher amount is a new warning for the same session.
  guard.install({ ...f, amount: 9.5 });
  guard.record(f.dataDir, { folder: f.claudeDir, session: "one", costUsd: 11, at: "2026-01-01T00:02:00.000Z" });
  assert.match(JSON.parse(run("one").stdout).systemMessage, /11\.00/);
});
test("settings and warning file problems say what to do", posix, t => {
  const f = fixture(t);
  const settings = path.join(f.claudeDir, "settings.json");
  fs.writeFileSync(settings, JSON.stringify({ pad: "x".repeat(1048576) }));
  assert.match(guard.status(f).error, /larger than 1 MiB.+Make it smaller/);
  fs.rmSync(settings);
  fs.symlinkSync(path.join(f.root, "gone.json"), settings);
  assert.match(guard.status(f).error, /link to a file that no longer exists/);
  fs.rmSync(settings);
  guard.install(f);
  const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  fs.writeFileSync(config, "x".repeat(20000));
  assert.match(guard.status(f).error, /missing or damaged.+Turn it off/);
  // A truncated config gets the same sentence, never the parser's text.
  fs.writeFileSync(config, '{"amount": 5,');
  assert.equal(guard.status(f).error, "The saved warning is missing or damaged, so it cannot warn. Turn it off to clean it up, then turn it on again.");
  assert.throws(() => guard.install(f), error => !/JSON|position/.test(error.message));
});
test("a config the hook would refuse shows Needs repair, not On", t => {
  const f = fixture(t);
  guard.install(f);
  const file = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  const good = JSON.parse(fs.readFileSync(file));
  for (const change of [{ dataDir: path.join(f.root, "elsewhere") }, { folder: "a".repeat(64) }, { settingsFile: path.join(f.root, "settings.json") }, { dataDir: undefined, folder: undefined, settingsFile: undefined }]) {
    fs.writeFileSync(file, JSON.stringify({ ...good, ...change }));
    const result = guard.status(f);
    assert.equal(result.installed, true);
    assert.equal(result.amount, null);
    assert.match(result.error, /missing or damaged/);
  }
  fs.writeFileSync(file, JSON.stringify(good));
  assert.equal(guard.status(f).error, null);
});
test("a hook prunes pending files that can no longer deliver and still sends its own notice", posix, t => {
  const f = fixture(t);
  guard.install(f);
  const settings = path.join(f.claudeDir, "settings.json");
  const command = JSON.parse(fs.readFileSync(settings)).hooks.PostToolUse[0].hooks[0].command;
  const run = session => spawnSync("sh", ["-c", command], { input: JSON.stringify({ session_id: session }), encoding: "utf8", env: { ...process.env, HOME: f.root, USERPROFILE: f.root } });
  const dir = path.join(f.dataDir, "spend-warning");
  const samples = () => path.join(dir, fs.readdirSync(dir).find(name => name.startsWith("samples-")));
  const pending = () => fs.readdirSync(samples()).filter(name => name.endsWith(".pending")).length;
  const at = "2026-01-01T00:00:00.000Z";
  guard.record(f.dataDir, { folder: f.claudeDir, session: "abandoned", costUsd: 6, at });
  guard.record(f.dataDir, { folder: f.claudeDir, session: "fresh", costUsd: 6, at });
  guard.record(f.dataDir, { folder: f.claudeDir, session: "active", costUsd: 7, at });
  const old = (Date.now() - 11 * 60 * 1000) / 1000;
  const id = value => require("node:crypto").createHash("sha256").update(value).digest("hex");
  fs.utimesSync(path.join(samples(), `${id("abandoned")}.pending`), old, old);
  assert.equal(pending(), 3);
  assert.match(JSON.parse(run("active").stdout).systemMessage, /7\.00/);
  assert.deepEqual(fs.readdirSync(samples()).filter(name => name.endsWith(".pending")), [`${id("fresh")}.pending`]);
  // After the amount is raised, a pending file below the new amount is dropped by any session's hook.
  guard.install({ ...f, amount: 8 });
  assert.equal(run("active").stdout, "");
  assert.equal(pending(), 0);
  // In the Needs repair state every pending file goes.
  guard.record(f.dataDir, { folder: f.claudeDir, session: "fresh", costUsd: 9, at: "2026-01-01T00:01:00.000Z" });
  assert.equal(pending(), 1);
  fs.writeFileSync(path.join(dir, guard.folderKey(f.claudeDir) + ".json"), "[]");
  assert.equal(run("other").status, 0);
  assert.equal(pending(), 0);
});
test("prune touches nothing for a path with .. or outside a spend-warning folder", posix, t => {
  const f = fixture(t);
  guard.install(f);
  guard.record(f.dataDir, { folder: f.claudeDir, session: "sample", costUsd: 6, at: "2026-01-01T00:00:00.000Z" });
  const dir = path.join(f.dataDir, "spend-warning");
  const samples = path.join(dir, fs.readdirSync(dir).find(name => name.startsWith("samples-")));
  const before = fs.readdirSync(samples).sort();
  assert.ok(before.some(name => name.endsWith(".pending")));
  const name = guard.folderKey(f.claudeDir) + ".json";
  const other = path.join(f.dataDir, "other");
  fs.cpSync(dir, other, { recursive: true });
  for (const file of [`${dir}/../spend-warning/${name}`, `${dir}/x/../${name}`, path.join(other, name), `spend-warning/${name}`]) guard.prune(file, null);
  assert.deepEqual(fs.readdirSync(samples).sort(), before);
  assert.deepEqual(fs.readdirSync(path.join(other, path.basename(samples))).sort(), before);
  guard.prune(path.join(dir, name), null);
  assert.equal(fs.readdirSync(samples).some(item => item.endsWith(".pending")), false);
});
for (const kind of ["deleted", "an array"]) {
  test(`hooks with a ${kind} config are reported for repair and turn off cleanly`, t => {
    const f = fixture(t);
    const settings = path.join(f.claudeDir, "settings.json");
    fs.writeFileSync(settings, "{}");
    guard.install(f);
    const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
    if (kind === "deleted") fs.rmSync(config);
    else fs.writeFileSync(config, "[]");
    const broken = guard.status(f);
    assert.equal(broken.installed, true);
    assert.equal(broken.amount, null);
    assert.match(broken.error, /missing or damaged.+Turn it off/);
    const off = guard.uninstall(f);
    assert.equal(off.installed, false);
    assert.equal(off.error, null);
    assert.deepEqual(JSON.parse(fs.readFileSync(settings)), {});
  });
}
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
  const command = JSON.parse(fs.readFileSync(path.join(f.claudeDir, "settings.json"))).hooks.PostToolUse[0].hooks[0].command;
  assert.match(command, /^powershell .*; exit 0 # usage-harbor-spend-warning [a-f0-9]{32}$/);
  assert.doesNotMatch(command, /\|\|/);
  assert.match(fs.readFileSync(path.join(f.dataDir, "spend-warning", `usage-harbor-spend-warning-${guard.folderKey(f.claudeDir)}.ps1`), "utf8"), /exit 0/);
});

test("bridge captures concurrent sessions before the folder snapshot is replaced", posix, t => {
  const f = { ...fixture(t), platform: process.platform };
  const bridge = require("../desktop/statusline.cjs");
  bridge.install(f);
  guard.install(f);
  const command = JSON.parse(fs.readFileSync(path.join(f.claudeDir, "settings.json"))).statusLine.command;
  const run = (id, cost, folder = f.claudeDir) => spawnSync("sh", ["-c", command], {
    input: JSON.stringify({ session_id: id, cost: { total_cost_usd: cost }, transcript_path: path.join(folder, "projects", "sample", `${id}.jsonl`) }),
    encoding: "utf8", env: { ...process.env, HOME: f.root, USERPROFILE: f.root },
  });
  assert.equal(run("one", 10).status, 0);
  assert.equal(run("two", 1).status, 0);
  assert.equal(run("three", 20, path.join(f.root, "other")).status, 0);
  const config = JSON.parse(fs.readFileSync(path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json")));
  assert.match(guard.warning(config, { session_id: "one" }), /10\.00/);
  assert.equal(guard.warning(config, { session_id: "two" }), null);
  assert.equal(guard.warning(config, { session_id: "three" }), null);
});

test("undoing the bridge also removes the warning and preserves other settings", t => {
  const f = fixture(t);
  const bridge = require("../desktop/statusline.cjs");
  const file = path.join(f.claudeDir, "settings.json");
  const original = { statusLine: { type: "command", command: "printf existing" }, hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "printf other" }] }] } };
  fs.writeFileSync(file, JSON.stringify(original));
  bridge.install(f);
  guard.install(f);
  guard.uninstallBridge(f);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), original);
  assert.equal(guard.status(f).installed, false);
});

test("settings and backup symlinks cannot redirect writes to another file", t => {
  const f = fixture(t);
  const settings = path.join(f.claudeDir, "settings.json");
  const sentinel = path.join(f.root, "sentinel");
  fs.writeFileSync(settings, '{}');
  fs.writeFileSync(sentinel, 'unchanged');
  fs.symlinkSync(sentinel, settings + '.usage-harbor-spend-warning-backup');
  fs.symlinkSync(sentinel, settings + `.${process.pid}.tmp`);
  assert.throws(() => guard.install(f), /Cannot replace/);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'unchanged');
  assert.equal(fs.lstatSync(settings + '.usage-harbor-spend-warning-backup').isSymbolicLink(), true);
  assert.equal(fs.lstatSync(settings).isSymbolicLink(), false);
});

test("disable prevents an in-flight sample from recreating its active generation", t => {
  const f = fixture(t);
  guard.install(f);
  const configPath = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  const config = JSON.parse(fs.readFileSync(configPath));
  const active = path.join(config.dataDir, `samples-${config.folder}-${config.generation}`);
  const readdir = fs.readdirSync;
  fs.readdirSync = (dir, ...args) => {
    const files = readdir(dir, ...args);
    if (dir === active) guard.uninstall(f);
    return files;
  };
  try {
    assert.throws(() => guard.record(f.dataDir, { folder: f.claudeDir, session: "sample", costUsd: 8, at: "2026-01-01T00:00:00.000Z" }), { code: "ENOENT" });
  } finally { fs.readdirSync = readdir; }
  assert.equal(fs.existsSync(active), false);
  assert.equal(fs.existsSync(configPath), false);
});

test("settings changed after the temporary file is written are preserved by saveSettings", t => {
  const f = fixture(t);
  const file = path.join(f.claudeDir, "settings.json");
  fs.writeFileSync(file, '{"model":"before"}');
  // A copy of the module that edits the file right after its temporary file closes, before the final check.
  const key = require.resolve("../desktop/statusline.cjs");
  const cached = require.cache[key];
  const { openSync, closeSync } = fs;
  const temporary = new Set();
  fs.openSync = (target, ...args) => {
    const fd = openSync(target, ...args);
    if (/^settings\.json\..+\.tmp$/.test(path.basename(String(target)))) temporary.add(fd);
    return fd;
  };
  fs.closeSync = fd => {
    closeSync(fd);
    if (temporary.delete(fd)) fs.writeFileSync(file, '{"model":"concurrent"}');
  };
  delete require.cache[key];
  let helpers;
  try { helpers = require(key).status.helpers; }
  finally { fs.openSync = openSync; fs.closeSync = closeSync; require.cache[key] = cached; }
  const { settings, text, identity } = helpers.readSettings(file);
  assert.throws(() => helpers.saveSettings(file, { ...settings, model: "updated" }, text, undefined, identity), /Settings changed/);
  assert.equal(fs.readFileSync(file, "utf8"), '{"model":"concurrent"}');
  assert.deepEqual(fs.readdirSync(f.claudeDir), ["settings.json"]);
});

test("enabling a warning refreshes a bridge installed by an older version", t => {
  const f = fixture(t);
  const bridge = require("../desktop/statusline.cjs");
  bridge.install(f);
  const script = path.join(f.dataDir, "statusline", "usage-harbor-statusline.sh");
  fs.writeFileSync(script, "#!/bin/sh\nexit 0\n");
  guard.install(f);
  assert.match(fs.readFileSync(script, "utf8"), /spend-warning\/capture-/);
});

test("concurrent samples retain the newer reading", async t => {
  const f = fixture(t);
  guard.install(f);
  const config = JSON.parse(fs.readFileSync(path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json")));
  const { spawn } = require("node:child_process");
  const code = 'require(process.argv[1]).record(process.argv[2], { folder: process.argv[3], session: "sample", at: process.argv[4], costUsd: Number(process.argv[5]) })';
  const run = (at, cost) => {
    const child = spawn(process.execPath, ["-e", code, f.script, f.dataDir, f.claudeDir, at, String(cost)], { env: { ...process.env, HOME: f.root, USERPROFILE: f.root } });
    return new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", code => code === 0 ? resolve() : reject(new Error(`exit ${code}`))); });
  };
  const older = run("2026-01-01T00:00:00.000Z", 1);
  const newer = run("2026-01-02T00:00:00.000Z", 8);
  await Promise.all([older, newer]);
  assert.match(guard.warning(config, { session_id: "sample" }), /8\.00/);
});


test("an interrupted sample writer does not prevent the next reading", t => {
  const f = fixture(t);
  guard.install(f);
  const config = JSON.parse(fs.readFileSync(path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json")));
  const samples = path.join(config.dataDir, `samples-${config.folder}-${config.generation}`);
  fs.writeFileSync(path.join(samples, "interrupted.tmp"), "partial");
  guard.record(f.dataDir, { folder: f.claudeDir, session: "sample", costUsd: 8, at: "2026-01-02T00:00:00.000Z" });
  assert.match(guard.warning(config, { session_id: "sample" }), /8\.00/);
});


test("a concurrent settings edit rolls back warning files and backup", t => {
  const f = fixture(t);
  const bridge = require("../desktop/statusline.cjs");
  const file = path.join(f.claudeDir, "settings.json");
  const backup = file + ".usage-harbor-spend-warning-backup";
  const dir = path.join(f.dataDir, "spend-warning");
  const config = path.join(dir, guard.folderKey(f.claudeDir) + ".json");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, '{"model":"before"}');
  fs.writeFileSync(backup, "old backup");
  fs.writeFileSync(config, "old config");
  const save = bridge.saveSettings;
  bridge.saveSettings = (...args) => {
    fs.writeFileSync(file, '{"model":"concurrent"}');
    return save(...args);
  };
  try { assert.throws(() => guard.install(f), /Settings changed/); }
  finally { bridge.saveSettings = save; }
  assert.equal(fs.readFileSync(file, "utf8"), '{"model":"concurrent"}');
  assert.equal(fs.readFileSync(backup, "utf8"), "old backup");
  assert.equal(fs.readFileSync(config, "utf8"), "old config");
  assert.equal(fs.existsSync(path.join(dir, `capture-${guard.folderKey(f.claudeDir).slice(0, 12)}.sh`)), false);
});

test("a predictable temporary settings symlink is not followed", t => {
  const f = fixture(t);
  const file = path.join(f.claudeDir, "settings.json");
  const sentinel = path.join(f.root, "sentinel");
  fs.writeFileSync(file, '{}');
  fs.writeFileSync(sentinel, 'unchanged');
  fs.symlinkSync(sentinel, file + `.${process.pid}.tmp`);
  guard.install(f);
  assert.equal(fs.readFileSync(sentinel, "utf8"), "unchanged");
  assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
});

test("a backup creation failure rolls back all earlier warning files", t => {
  const f = fixture(t);
  const bridge = require("../desktop/statusline.cjs");
  const file = path.join(f.claudeDir, "settings.json");
  fs.writeFileSync(file, '{"model":"sample"}');
  const original = bridge.writeAtomic;
  bridge.writeAtomic = (target, ...args) => {
    if (target.endsWith(".usage-harbor-spend-warning-backup")) throw Object.assign(new Error("synthetic backup failure"), { code: "EISDIR" });
    return original(target, ...args);
  };
  try { assert.throws(() => guard.install(f), { code: "EISDIR" }); }
  finally { bridge.writeAtomic = original; }
  const dir = path.join(f.dataDir, "spend-warning");
  const id = guard.folderKey(f.claudeDir);
  assert.equal(fs.existsSync(path.join(dir, id + ".json")), false);
  assert.equal(fs.existsSync(path.join(dir, `capture-${id.slice(0, 12)}.sh`)), false);
  assert.equal(guard.status(f).installed, false);
  assert.equal(fs.readFileSync(file, "utf8"), '{"model":"sample"}');
  assert.equal(guard.install(f).installed, true);
  assert.equal(guard.uninstall(f).installed, false);
});

test("a failed generation retirement leaves the hook on and undo can be retried", t => {
  const f = fixture(t);
  const file = path.join(f.claudeDir, "settings.json");
  const other = { hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "printf other" }] }] } };
  fs.writeFileSync(file, JSON.stringify(other));
  guard.install(f);
  const original = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (String(from).includes("samples-")) throw Object.assign(new Error("synthetic retirement failure"), { code: "EACCES" });
    return original(from, to);
  };
  try { assert.throws(() => guard.uninstall(f), { code: "EACCES" }); }
  finally { fs.renameSync = original; }
  assert.equal(guard.status(f).installed, true);
  guard.record(f.dataDir, { folder: f.claudeDir, session: "sample", costUsd: 8, at: "2026-01-01T00:00:00.000Z" });
  assert.equal(guard.uninstall(f).installed, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), other);
});

test("a concurrent edit before deleting created settings is preserved and undo can be retried", t => {
  const f = fixture(t);
  const bridge = require("../desktop/statusline.cjs");
  const file = path.join(f.claudeDir, "settings.json");
  guard.install(f);
  const original = bridge.removeSettings;
  bridge.removeSettings = (...args) => {
    const settings = JSON.parse(fs.readFileSync(file));
    settings.model = "concurrent";
    fs.writeFileSync(file, JSON.stringify(settings));
    return original(...args);
  };
  try { assert.throws(() => guard.uninstall(f), /Settings changed/); }
  finally { bridge.removeSettings = original; }
  assert.equal(guard.status(f).installed, true);
  assert.equal(JSON.parse(fs.readFileSync(file)).model, "concurrent");
  assert.equal(guard.uninstall(f).installed, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { model: "concurrent" });
});

test("deleting created settings refuses a replacement symlink", t => {
  const f = fixture(t);
  const bridge = require("../desktop/statusline.cjs");
  const file = path.join(f.claudeDir, "settings.json");
  const target = path.join(f.root, "other-settings");
  fs.writeFileSync(target, '{"model":"sample"}');
  fs.symlinkSync(target, file);
  assert.throws(() => bridge.removeSettings(file, '{"model":"sample"}'), /Settings changed/);
  assert.equal(fs.readFileSync(target, "utf8"), '{"model":"sample"}');
});

test("restore metadata exists before saving settings and no later settings read is needed", t => {
  const f = fixture(t);
  const bridge = require("../desktop/statusline.cjs");
  const file = path.join(f.claudeDir, "settings.json");
  const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  const { saveSettings: save, readSettings, status } = bridge;
  const later = [];
  let committed = false;
  bridge.readSettings = (...args) => { if (committed) later.push("readSettings"); return readSettings(...args); };
  bridge.status = Object.assign((...args) => { if (committed) later.push("status"); return status(...args); }, status);
  bridge.saveSettings = (...args) => {
    assert.match(JSON.parse(fs.readFileSync(config, "utf8")).wrote, /^[a-f0-9]{64}$/);
    const result = save(...args);
    committed = true;
    return result;
  };
  try { assert.equal(guard.install(f).installed, true); }
  finally { Object.assign(bridge, { saveSettings: save, readSettings, status }); }
  assert.deepEqual(later, []);
  assert.equal(guard.uninstall(f).installed, false);
  assert.equal(fs.existsSync(file), false);
});

test("replacing settings with a symlink to identical bytes is refused", t => {
  const f = fixture(t);
  const bridge = require("../desktop/statusline.cjs");
  const file = path.join(f.claudeDir, "settings.json");
  const other = path.join(f.root, "other-settings");
  const original = '{"model":"sample"}';
  fs.writeFileSync(file, original);
  fs.writeFileSync(other, original);
  const save = bridge.saveSettings;
  bridge.saveSettings = (...args) => {
    fs.rmSync(file);
    fs.symlinkSync(other, file);
    return save(...args);
  };
  try { assert.throws(() => guard.install(f), /Settings changed/); }
  finally { bridge.saveSettings = save; }
  assert.equal(fs.readFileSync(other, "utf8"), original);
  assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
});

test("an existing settings symlink is preserved during install and undo", t => {
  const f = fixture(t);
  const file = path.join(f.claudeDir, "settings.json");
  const other = path.join(f.root, "other-settings");
  const original = '{"model":"sample"}';
  fs.writeFileSync(other, original);
  fs.symlinkSync(other, file);
  assert.equal(guard.install(f).installed, true);
  assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
  assert.equal(guard.uninstall(f).installed, false);
  assert.equal(fs.readFileSync(other, "utf8"), original);
  assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
});

test("config deletion failure leaves cleanup visible and retryable", t => {
  const f = fixture(t);
  guard.install(f);
  const file = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  const remove = fs.rmSync;
  fs.rmSync = (target, ...options) => {
    if (target === file) throw Object.assign(new Error("synthetic cleanup failure"), { code: "EACCES" });
    return remove(target, ...options);
  };
  try { assert.throws(() => guard.uninstall(f), { code: "EACCES" }); }
  finally { fs.rmSync = remove; }
  assert.equal(guard.status(f).installed, false);
  assert.equal(guard.status(f).cleanupPending, true);
  assert.equal(guard.uninstall(f).cleanupPending, false);
});

test("both post-tool hooks continue on failure and keep unrelated hooks", t => {
  const f = fixture(t);
  const file = path.join(f.claudeDir, "settings.json");
  const other = { hooks: {
    PreToolUse: [{ hooks: [{ type: "command", command: "printf before" }] }],
    PostToolUse: [{ hooks: [{ type: "command", command: "printf success" }] }],
    PostToolUseFailure: [{ hooks: [{ type: "command", command: "printf failure" }] }],
  } };
  fs.writeFileSync(file, JSON.stringify(other));
  guard.install(f);
  const settings = JSON.parse(fs.readFileSync(file));
  for (const event of ["PostToolUse", "PostToolUseFailure"]) {
    const hook = settings.hooks[event][1].hooks[0];
    assert.equal(hook.onFailure, undefined);
    assert.equal(hook.async, true);
  }
  assert.deepEqual(settings.hooks.PreToolUse, other.hooks.PreToolUse);
  const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  for (const event of ["PostToolUse", "PostToolUseFailure"]) {
    guard.record(f.dataDir, { folder: f.claudeDir, session: event, costUsd: 8, at: "2026-01-01T00:00:00.000Z" });
    const run = spawnSync(process.execPath, [f.script, config], { input: JSON.stringify({ session_id: event, hook_event_name: event }), encoding: "utf8", env: { ...process.env, HOME: f.root, USERPROFILE: f.root } });
    const output = JSON.parse(run.stdout);
    assert.equal(run.status, 0);
    assert.equal(output.hookSpecificOutput.hookEventName, event);
    assert.match(output.systemMessage, /8\.00/);
    assert.equal(Object.hasOwn(output, "decision"), false);
    assert.notEqual(output.continue, false);
  }
  guard.uninstall(f);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), other);
});

test("an interrupted install cannot record from an uncommitted generation", posix, t => {
  const f = { ...fixture(t), platform: process.platform };
  const bridge = require("../desktop/statusline.cjs");
  bridge.install(f);
  const command = JSON.parse(fs.readFileSync(path.join(f.claudeDir, "settings.json"))).statusLine.command;
  const code = 'const bridge = require(process.argv[1]); bridge.saveSettings = () => process.exit(91); require(process.argv[2]).install(JSON.parse(process.argv[3]))';
  const interrupted = spawnSync(process.execPath, ["-e", code, path.resolve(__dirname, "../desktop/statusline.cjs"), f.script, JSON.stringify(f)], { env: { ...process.env, HOME: f.root, USERPROFILE: f.root } });
  assert.equal(interrupted.status, 91);
  const config = JSON.parse(fs.readFileSync(path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json")));
  const input = JSON.stringify({ session_id: "sample", cost: { total_cost_usd: 8 }, transcript_path: path.join(f.claudeDir, "projects", "sample", "sample.jsonl") });
  const run = spawnSync("sh", ["-c", command], { input, encoding: "utf8", env: { ...process.env, HOME: f.root, USERPROFILE: f.root } });
  assert.equal(run.status, 0);
  assert.doesNotMatch(run.stdout, /Usage Harbor:/);
  const samples = path.join(config.dataDir, `samples-${config.folder}-${config.generation}`);
  assert.deepEqual(fs.readdirSync(samples), []);
  assert.equal(guard.status(f).cleanupPending, true);
  assert.equal(guard.uninstall(f).cleanupPending, false);
});

test("statusline warns without a tool call and preserves the previous line", posix, t => {
  const f = { ...fixture(t), platform: process.platform };
  const bridge = require("../desktop/statusline.cjs");
  const file = path.join(f.claudeDir, "settings.json");
  fs.writeFileSync(file, JSON.stringify({ statusLine: { type: "command", command: "echo 'existing line'" } }));
  bridge.install(f);
  guard.install(f);
  const command = JSON.parse(fs.readFileSync(file)).statusLine.command;
  const run = cost => spawnSync("sh", ["-c", command], { input: JSON.stringify({ session_id: "sample", cost: { total_cost_usd: cost }, transcript_path: path.join(f.claudeDir, "projects", "sample", "sample.jsonl") }), encoding: "utf8", env: { ...process.env, HOME: f.root, USERPROFILE: f.root } });
  const below = run(1);
  assert.match(below.stdout, /existing line/);
  assert.doesNotMatch(below.stdout, /Usage Harbor:/);
  const above = run(8);
  assert.equal(above.status, 0);
  assert.match(above.stdout, /existing line/);
  assert.match(above.stdout, /Usage Harbor:.*8\.00/);
});

test("upgrading and undoing removes the old marked pre-tool hook without restoring it", t => {
  const f = fixture(t);
  const file = path.join(f.claudeDir, "settings.json");
  const unrelated = { type: "command", command: "printf other" };
  const legacy = { type: "command", command: "false # usage-harbor-spend-warning" };
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ hooks: [unrelated, legacy] }] }, model: "sample" }));
  guard.install(f);
  const updated = JSON.parse(fs.readFileSync(file));
  assert.deepEqual(updated.hooks.PreToolUse[0].hooks, [unrelated]);
  for (const event of ["PostToolUse", "PostToolUseFailure"]) assert.equal(updated.hooks[event][0].hooks[0].onFailure, undefined);
  guard.uninstall(f);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { hooks: { PreToolUse: [{ hooks: [unrelated] }] }, model: "sample" });
});

test("an async hook with an unfinished input exits successfully on its own", async t => {
  const f = fixture(t);
  guard.install(f);
  const { spawn } = require("node:child_process");
  const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  // stdin stays open, so only the hook's own deadline can end it. The test has its own, longer one that kills the child.
  const child = spawn(process.execPath, [f.script, config], { env: { ...process.env, HOME: f.root, USERPROFILE: f.root } });
  t.after(() => child.kill("SIGKILL"));
  let expired = false;
  const timer = setTimeout(() => { expired = true; child.kill("SIGKILL"); }, 20000);
  let result;
  try { result = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", code => resolve(code)); }); }
  finally { clearTimeout(timer); }
  assert.equal(expired, false, "the hook did not stop on its own deadline");
  assert.equal(result, 0);
});

test("the installed shell command quotes spaces, apostrophes and dollar signs", posix, t => {
  const f = fixture(t);
  f.dataDir = path.join(f.root, "data ' $ name");
  guard.install(f);
  guard.record(f.dataDir, { folder: f.claudeDir, session: "sample", costUsd: 8, at: "2026-01-01T00:00:00.000Z" });
  const command = JSON.parse(fs.readFileSync(path.join(f.claudeDir, "settings.json"))).hooks.PostToolUse[0].hooks[0].command;
  const run = spawnSync("sh", ["-c", command], { input: '{"session_id":"sample"}', encoding: "utf8", env: { ...process.env, HOME: f.root, USERPROFILE: f.root } });
  assert.equal(run.status, 0);
  assert.match(JSON.parse(run.stdout).systemMessage, /8\.00/);
});

test("hook config path must be a matching regular app-data file", t => {
  const f = fixture(t);
  guard.install(f);
  guard.record(f.dataDir, { folder: f.claudeDir, session: "sample", costUsd: 8, at: "2026-01-01T00:00:00.000Z" });
  const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  const payload = '{"session_id":"sample"}';
  const run = file => spawnSync(process.execPath, [f.script, file], { input: payload, encoding: "utf8", env: { ...process.env, HOME: f.root, USERPROFILE: f.root } });
  assert.match(JSON.parse(run(config).stdout).systemMessage, /8\.00/);
  const validConfig = fs.readFileSync(config, "utf8");
  fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(validConfig), padding: "x".repeat(16384) }));
  assert.equal(run(config).stdout, "");
  fs.writeFileSync(config, validConfig);
  const traversal = [path.dirname(config), "..", "spend-warning", path.basename(config)].join(path.sep);
  assert.equal(run(traversal).stdout, "");
  const saved = config + ".saved";
  fs.renameSync(config, saved);
  fs.symlinkSync(saved, config);
  assert.equal(run(config).stdout, "");
  fs.rmSync(config);
  fs.renameSync(saved, config);
  const unrelated = path.join(f.root, "config.json");
  fs.writeFileSync(unrelated, fs.readFileSync(config));
  assert.equal(run(unrelated).status, 0);
  assert.equal(run(unrelated).stdout, "");
  const data = JSON.parse(fs.readFileSync(config));
  data.dataDir = f.root;
  fs.writeFileSync(config, JSON.stringify(data));
  assert.equal(run(config).stdout, "");
  fs.writeFileSync(config, JSON.stringify({ ...data, dataDir: path.dirname(config), folder: "a".repeat(64) }));
  assert.equal(run(config).stdout, "");
});

test("Windows launchers stay isolated across folders, rollback and undo", t => {
  const first = { ...fixture(t), platform: "win32" };
  const second = { ...first, claudeDir: path.join(first.root, "second config") };
  fs.mkdirSync(second.claudeDir);
  const firstFile = path.join(first.claudeDir, "settings.json");
  const secondFile = path.join(second.claudeDir, "settings.json");
  const other = { hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "echo other" }] }] } };
  fs.writeFileSync(firstFile, JSON.stringify(other));
  fs.writeFileSync(secondFile, JSON.stringify(other));
  guard.install(first);
  const folder = path.join(first.dataDir, "spend-warning");
  const firstId = guard.folderKey(first.claudeDir);
  const secondId = guard.folderKey(second.claudeDir);
  const launcher = id => path.join(folder, `usage-harbor-spend-warning-${id}.ps1`);
  const config = id => path.join(folder, `${id}.json`);
  const firstScript = fs.readFileSync(launcher(firstId), "utf8");
  assert.ok(firstScript.includes(config(firstId)));
  const bridge = require("../desktop/statusline.cjs");
  const save = bridge.saveSettings;
  bridge.saveSettings = () => { throw Object.assign(new Error("synthetic install failure"), { code: "EIO" }); };
  try { assert.throws(() => guard.install(second), { code: "EIO" }); }
  finally { bridge.saveSettings = save; }
  assert.equal(fs.readFileSync(launcher(firstId), "utf8"), firstScript);
  assert.equal(fs.existsSync(launcher(secondId)), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(secondFile)), other);
  guard.install(second);
  assert.equal(fs.readFileSync(launcher(firstId), "utf8"), firstScript);
  const secondScript = fs.readFileSync(launcher(secondId), "utf8");
  assert.ok(secondScript.includes(config(secondId)));
  assert.notEqual(firstScript, secondScript);
  const hook = file => JSON.parse(fs.readFileSync(file)).hooks.PostToolUse[0].hooks[0];
  assert.ok(hook(firstFile).command.includes(path.basename(launcher(firstId))));
  assert.ok(hook(secondFile).command.includes(path.basename(launcher(secondId))));
  assert.equal(hook(firstFile).async, true);
  assert.equal(hook(secondFile).onFailure, undefined);
  const at = "2026-01-01T00:00:00.000Z";
  guard.record(first.dataDir, { folder: first.claudeDir, session: "sample", costUsd: 8, at });
  guard.record(second.dataDir, { folder: second.claudeDir, session: "sample", costUsd: 1, at });
  assert.match(guard.warning(JSON.parse(fs.readFileSync(config(firstId))), { session_id: "sample" }), /8\.00/);
  assert.equal(guard.warning(JSON.parse(fs.readFileSync(config(secondId))), { session_id: "sample" }), null);
  if (process.platform === "win32") {
    const run = script => spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], { input: '{"session_id":"sample"}', encoding: "utf8", env: { ...process.env, HOME: first.root, USERPROFILE: first.root } });
    assert.match(JSON.parse(run(launcher(firstId)).stdout).systemMessage, /8\.00/);
    assert.equal(run(launcher(secondId)).stdout.trim(), "");
  }
  guard.uninstall(second);
  assert.equal(fs.existsSync(launcher(secondId)), false);
  assert.equal(fs.readFileSync(launcher(firstId), "utf8"), firstScript);
  assert.equal(guard.status(first).installed, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(secondFile)), other);
  guard.uninstall(first);
  assert.deepEqual(JSON.parse(fs.readFileSync(firstFile)), other);
});

test("a hooks value that is not an array is not ours and never throws", t => {
  const f = fixture(t);
  const file = path.join(f.claudeDir, "settings.json");
  const broken = { hooks: {} };
  const original = JSON.stringify({ hooks: { PostToolUse: [broken], PostToolUseFailure: [broken] } });
  fs.writeFileSync(file, original);
  assert.equal(guard.status(f).installed, false);
  assert.equal(guard.install(f).installed, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).hooks.PostToolUse[0], broken);
  assert.equal(guard.status(f).installed, true);
  guard.record(f.dataDir, { folder: f.claudeDir, session: "sample", costUsd: 8, at: "2026-01-01T00:00:00.000Z" });
  const config = JSON.parse(fs.readFileSync(path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json")));
  assert.match(guard.warning(config, { session_id: "sample" }), /8\.00/);
  guard.uninstallBridge(f);
  assert.equal(guard.status(f).installed, false);
  assert.equal(fs.readFileSync(file, "utf8"), original);
});

test("a warning whose app paths stopped resolving is reported off and turning it on repairs it", t => {
  const f = fixture(t);
  const make = name => { const file = path.join(f.root, name); fs.writeFileSync(file, ""); return file; };
  const first = { ...f, executable: make("first app"), script: make("first script") };
  const hook = () => JSON.parse(fs.readFileSync(path.join(f.claudeDir, "settings.json"))).hooks.PostToolUse[0].hooks[0].command;
  assert.equal(guard.install(first).installed, true);
  assert.equal(guard.status(first).installed, true);
  fs.rmSync(first.executable);
  const stale = guard.status(first);
  assert.deepEqual([stale.installed, stale.cleanupPending, stale.amount], [false, true, 5]);
  assert.match(stale.error, /Turn it on again/);
  const second = { ...first, executable: make("second app") };
  assert.equal(guard.install(second).installed, true);
  assert.equal(guard.status(second).error, null);
  assert.ok(hook().includes("second app"));
  fs.rmSync(second.executable);
  assert.equal(guard.uninstall(second).cleanupPending, false);
});

test("turning the warning off from a linked folder removes the backup the first folder made", t => {
  const f = fixture(t);
  const linked = { ...f, claudeDir: path.join(f.root, "linked config") };
  const file = path.join(f.claudeDir, "settings.json");
  const original = '{ "model": "sample", "env": { "KEY": "secret" } }';
  fs.mkdirSync(linked.claudeDir);
  fs.writeFileSync(file, original);
  fs.symlinkSync(file, path.join(linked.claudeDir, "settings.json"));
  assert.equal(guard.folderKey(f.claudeDir), guard.folderKey(linked.claudeDir));
  guard.install(f);
  guard.install(linked);
  const backup = file + ".usage-harbor-spend-warning-backup";
  assert.equal(fs.existsSync(backup), true);
  guard.uninstall(linked);
  assert.equal(fs.existsSync(backup), false);
  assert.equal(guard.status(f).cleanupPending, false);
  assert.equal(guard.status(linked).cleanupPending, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), JSON.parse(original));
});

test("updating an untouched warning keeps undo restoring the original bytes", t => {
  const f = fixture(t);
  const file = path.join(f.claudeDir, "settings.json");
  const original = '{ "model": "sample", "number": 1.0 }';
  fs.writeFileSync(file, original);
  guard.install(f);
  guard.install({ ...f, executable: path.join(f.root, "moved app") });
  assert.ok(fs.readFileSync(file, "utf8").includes("moved app"));
  guard.uninstall(f);
  assert.equal(fs.readFileSync(file, "utf8"), original);
});


test("updating after an outside edit still undoes only the hooks", t => {
  const f = fixture(t);
  const file = path.join(f.claudeDir, "settings.json");
  fs.writeFileSync(file, '{ "model": "sample" }');
  guard.install(f);
  const edited = JSON.parse(fs.readFileSync(file));
  edited.theme = "dark";
  fs.writeFileSync(file, JSON.stringify(edited));
  guard.install({ ...f, executable: path.join(f.root, "moved app") });
  guard.uninstall(f);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { model: "sample", theme: "dark" });
});

test("a capture bound to an earlier opt-in cannot write into a later one", t => {
  const f = fixture(t);
  const configFile = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  guard.install(f);
  const earlier = JSON.parse(fs.readFileSync(configFile)).generation;
  guard.uninstall(f);
  guard.install(f);
  const current = JSON.parse(fs.readFileSync(configFile));
  const samples = path.join(f.dataDir, "spend-warning", `samples-${current.folder}-${current.generation}`);
  const reading = { folder: f.claudeDir, session: "sample", costUsd: 8, at: "2026-01-01T00:00:00.000Z" };
  assert.notEqual(earlier, current.generation);
  guard.record(f.dataDir, reading, earlier);
  assert.deepEqual(fs.readdirSync(samples), []);
  guard.record(f.dataDir, reading, current.generation);
  assert.equal(fs.readdirSync(samples).filter(name => name.endsWith(".json")).length, 1);
});

const mkfifo = { skip: process.platform === "win32" && "mkfifo" };

test("warning cost samples reject special files and replacement races without blocking", mkfifo, t => {
  const f = fixture(t);
  guard.install(f);
  guard.record(f.dataDir, { folder: f.claudeDir, session: "sample", costUsd: 8, at: "2026-01-01T00:00:00.000Z" });
  const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  const data = JSON.parse(fs.readFileSync(config));
  const samples = path.join(data.dataDir, `samples-${data.folder}-${data.generation}`);
  const sample = path.join(samples, fs.readdirSync(samples)[0]);
  const original = fs.readFileSync(sample, "utf8");
  const env = { ...process.env, HOME: f.root, USERPROFILE: f.root };
  const run = () => spawnSync(process.execPath, [f.script, config], { input: '{"session_id":"sample"}', encoding: "utf8", env, timeout: 1500 });
  fs.rmSync(sample);
  assert.equal(spawnSync("mkfifo", [sample]).status, 0);
  const fifo = run();
  assert.equal(fifo.error, undefined);
  assert.equal(fifo.status, 0);
  assert.equal(fifo.stdout, "");
  fs.rmSync(sample);
  const target = path.join(f.root, "sample-target");
  fs.writeFileSync(target, original);
  fs.symlinkSync(target, sample);
  assert.equal(run().stdout, "");
  fs.rmSync(sample);
  fs.writeFileSync(sample, "x".repeat(2048));
  assert.equal(run().stdout, "");
  fs.writeFileSync(sample, original);
  const code = `const fs = require("node:fs"), cp = require("node:child_process");
    const sample = process.argv[1], guard = require(process.argv[2]), config = JSON.parse(fs.readFileSync(process.argv[3]));
    const open = fs.openSync; fs.openSync = (file, ...args) => { if (file === sample) { fs.unlinkSync(file); cp.execFileSync("mkfifo", [file]); } return open(file, ...args); };
    guard.warning(config, { session_id: "sample" });`;
  const race = spawnSync(process.execPath, ["-e", code, sample, f.script, config], { encoding: "utf8", env, timeout: 1500 });
  assert.equal(race.error, undefined);
  assert.equal(race.status, 0);
  assert.equal(fs.lstatSync(sample).isFIFO(), true);
  fs.rmSync(sample);
  fs.writeFileSync(sample, original);
  assert.match(JSON.parse(run().stdout).systemMessage, /8\.00/);
});

test("config replacement with a FIFO does not block the hook", mkfifo, t => {
  const f = fixture(t);
  guard.install(f);
  const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  const preload = path.join(f.root, "replace-config.cjs");
  fs.writeFileSync(preload, `const fs = require("node:fs"), cp = require("node:child_process"), open = fs.openSync;
    fs.openSync = (file, ...args) => { if (file === process.env.TEST_CONFIG) { fs.unlinkSync(file); cp.execFileSync("mkfifo", [file]); } return open(file, ...args); };`);
  const env = { ...process.env, HOME: f.root, USERPROFILE: f.root, TEST_CONFIG: config };
  const run = spawnSync(process.execPath, ["--require", preload, f.script, config], { input: '{"session_id":"sample"}', encoding: "utf8", env, timeout: 1500 });
  assert.equal(run.error, undefined);
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "");
  assert.equal(fs.lstatSync(config).isFIFO(), true);
});

test("statusline capture skips a FIFO settings file without blocking", mkfifo, t => {
  const f = fixture(t);
  guard.install(f);
  const settings = path.join(f.claudeDir, "settings.json");
  const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  fs.rmSync(settings);
  assert.equal(spawnSync("mkfifo", [settings]).status, 0);
  const payload = JSON.stringify({ session_id: "sample", cost: { total_cost_usd: 8 }, transcript_path: path.join(f.claudeDir, "projects", "sample", "sample.jsonl") });
  const run = spawnSync(process.execPath, [f.script, "--record", config], { input: payload, encoding: "utf8", env: { ...process.env, HOME: f.root, USERPROFILE: f.root }, timeout: 1500 });
  assert.equal(run.error, undefined);
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "");
});

test("statusline capture accepts an existing settings symlink", t => {
  const f = fixture(t);
  const settings = path.join(f.claudeDir, "settings.json");
  const target = path.join(f.root, "linked-settings");
  fs.writeFileSync(target, '{}');
  fs.symlinkSync(target, settings);
  guard.install(f);
  const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  const payload = JSON.stringify({ session_id: "sample", cost: { total_cost_usd: 8 }, transcript_path: path.join(f.claudeDir, "projects", "sample", "sample.jsonl") });
  const run = spawnSync(process.execPath, [f.script, "--record", config], { input: payload, encoding: "utf8", env: { ...process.env, HOME: f.root, USERPROFILE: f.root }, timeout: 1500 });
  assert.equal(run.status, 0);
  assert.match(run.stdout, /8\.00/);
  assert.equal(fs.lstatSync(settings).isSymbolicLink(), true);
});

test("an unreadable warning config shows as an error and does not block status or undo", mkfifo, t => {
  const f = fixture(t);
  guard.install(f);
  const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  fs.rmSync(config);
  assert.equal(spawnSync("mkfifo", [config]).status, 0);
  const code = 'const guard = require(process.argv[1]); const o = JSON.parse(process.argv[2]); const s = guard.status(o); if (!s.error) process.exit(3); guard.uninstall(o);';
  const run = spawnSync(process.execPath, ["-e", code, f.script, JSON.stringify(f)], { env: { ...process.env, HOME: f.root, USERPROFILE: f.root }, timeout: 1500 });
  assert.equal(run.error, undefined);
  assert.equal(run.status, 0, String(run.stderr));
  assert.equal(guard.status(f).installed, false);
  assert.equal(fs.existsSync(config), false);
});

for (const kind of ["missing", "invalid", "generation", "wrote", "created"]) {
  test(`install preserves settings and bridge files when the warning config has ${kind} metadata`, t => {
    const f = fixture(t);
    const bridge = require("../desktop/statusline.cjs");
    bridge.install(f);
    guard.install(f);
    const settingsFile = path.join(f.claudeDir, "settings.json");
    const settings = JSON.parse(fs.readFileSync(settingsFile));
    // A bridge from another data folder, which updating the warning would otherwise rewrite first.
    settings.statusLine.command = settings.statusLine.command.replace(f.dataDir, path.join(f.root, "old-data"));
    fs.writeFileSync(settingsFile, JSON.stringify(settings));
    const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
    if (kind === "missing") fs.rmSync(config);
    else if (kind === "invalid") fs.writeFileSync(config, "{}");
    else {
      const state = JSON.parse(fs.readFileSync(config));
      delete state[kind];
      fs.writeFileSync(config, JSON.stringify(state));
    }
    const dirs = [f.claudeDir, path.join(f.dataDir, "statusline"), path.join(f.dataDir, "spend-warning")];
    const snapshot = () => dirs.flatMap(dir => fs.readdirSync(dir).sort().filter(name => fs.lstatSync(path.join(dir, name)).isFile()).map(name => [path.join(dir, name), fs.readFileSync(path.join(dir, name), "utf8")]));
    const before = snapshot();
    assert.throws(() => guard.install(f), /missing or damaged/);
    assert.deepEqual(snapshot(), before);
  });
}

test("an unavailable warning config still allows removing only our hooks", t => {
  for (const contents of ["{broken", "{}", '{"amount":5}', null]) {
    const f = fixture(t);
    const settings = path.join(f.claudeDir, "settings.json");
    const other = { hooks: [{ type: "command", command: "printf other" }] };
    fs.writeFileSync(settings, JSON.stringify({ theme: "light", hooks: { PostToolUse: [other] } }));
    guard.install(f);
    const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
    if (contents === null) fs.rmSync(config);
    else fs.writeFileSync(config, contents);
    assert.equal(guard.uninstall(f).installed, false);
    assert.deepEqual(JSON.parse(fs.readFileSync(settings)), { theme: "light", hooks: { PostToolUse: [other] } });
    // Nothing of ours is left to retry.
    assert.equal(guard.status(f).cleanupPending, false);
    assert.equal(fs.existsSync(settings + ".usage-harbor-spend-warning-backup"), false);
  }
});

test("the bridge can be turned off when the warning config is malformed", t => {
  const f = fixture(t);
  const bridge = require("../desktop/statusline.cjs");
  bridge.install(f);
  guard.install(f);
  fs.writeFileSync(path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json"), "{broken");
  assert.equal(guard.uninstallBridge(f).installed, false);
  assert.equal(guard.status(f).installed, false);
  // The bridge made the settings file, and nothing else changed it, so undoing both removes it.
  assert.equal(fs.existsSync(path.join(f.claudeDir, "settings.json")), false);
});

test("undo with a malformed config keeps a settings symlink and rejects a concurrent edit", t => {
  const f = fixture(t);
  const bridge = require("../desktop/statusline.cjs");
  const settings = path.join(f.claudeDir, "settings.json");
  const target = path.join(f.root, "linked-settings");
  fs.writeFileSync(target, '{"theme":"before"}');
  fs.symlinkSync(target, settings);
  guard.install(f);
  const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  fs.writeFileSync(config, "{broken");
  const save = bridge.saveSettings;
  bridge.saveSettings = (...args) => {
    const updated = JSON.parse(fs.readFileSync(target));
    updated.theme = "concurrent";
    fs.writeFileSync(target, JSON.stringify(updated));
    return save(...args);
  };
  try { assert.throws(() => guard.uninstall(f), /Settings changed/); }
  finally { bridge.saveSettings = save; }
  assert.equal(fs.lstatSync(settings).isSymbolicLink(), true);
  assert.equal(JSON.parse(fs.readFileSync(target)).theme, "concurrent");
  assert.equal(guard.status(f).installed, true);
  assert.equal(fs.readFileSync(config, "utf8"), "{broken");
  guard.uninstall(f);
  assert.equal(fs.lstatSync(settings).isSymbolicLink(), true);
  assert.equal(JSON.parse(fs.readFileSync(target)).theme, "concurrent");
  assert.equal(guard.status(f).installed, false);
});

test("refresh repairs a moved app, leaves a working one alone and keeps one backup", t => {
  const f = fixture(t);
  const settings = path.join(f.claudeDir, "settings.json");
  const original = '{ "model": "sample", "number": 1.0 }';
  fs.writeFileSync(settings, original);
  // The old app path never existed here, which is how a moved app looks to the saved paths.
  guard.install({ ...f, executable: path.join(f.root, "old app") });
  assert.equal(guard.status(f).moved, true);
  const refreshed = guard.refresh({ ...f, executable: process.execPath });
  assert.equal(refreshed.installed, true);
  assert.equal(refreshed.amount, 5);
  const command = JSON.parse(fs.readFileSync(settings)).hooks.PostToolUse[0].hooks[0].command;
  assert.ok(command.includes(process.execPath));
  // Paths that resolve are not rewritten: the settings file is not replaced.
  const inode = fs.statSync(settings).ino;
  guard.refresh({ ...f, executable: path.join(f.root, "another app") });
  assert.equal(fs.statSync(settings).ino, inode);
  // A repair is an update, so undo still restores the original bytes.
  guard.uninstall(f);
  assert.equal(fs.readFileSync(settings, "utf8"), original);
  assert.equal(guard.executablePath({ APPIMAGE: "/tmp/example.AppImage" }, "/tmp/mounted"), "/tmp/example.AppImage");
  assert.equal(guard.executablePath({}, "/tmp/mounted"), "/tmp/mounted");
});

test("refresh reports a refused repair and changes nothing when the saved warning is invalid", t => {
  const f = fixture(t);
  guard.install({ ...f, executable: path.join(f.root, "old app") });
  const config = path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
  const state = JSON.parse(fs.readFileSync(config));
  delete state.wrote;
  fs.writeFileSync(config, JSON.stringify(state));
  const settings = fs.readFileSync(path.join(f.claudeDir, "settings.json"), "utf8");
  assert.match(guard.refresh(f).error, /missing or damaged/);
  assert.equal(fs.readFileSync(path.join(f.claudeDir, "settings.json"), "utf8"), settings);
});

test("refresh rejects FIFO settings and config without blocking", mkfifo, t => {
  for (const target of ["settings", "config"]) {
    const f = fixture(t);
    guard.install({ ...f, executable: path.join(f.root, "old app") });
    const file = target === "settings" ? path.join(f.claudeDir, "settings.json") : path.join(f.dataDir, "spend-warning", guard.folderKey(f.claudeDir) + ".json");
    fs.rmSync(file);
    assert.equal(spawnSync("mkfifo", [file]).status, 0);
    const code = "const guard = require(process.argv[1]); guard.refresh(JSON.parse(process.argv[2]));";
    const run = spawnSync(process.execPath, ["-e", code, f.script, JSON.stringify(f)], { env: { ...process.env, HOME: f.root, USERPROFILE: f.root }, timeout: 1500 });
    assert.equal(run.error, undefined, target);
    assert.equal(run.status, 0, target);
    assert.equal(fs.lstatSync(file).isFIFO(), true);
  }
});

test("refresh rejects settings, config and snapshot replacement races without blocking", mkfifo, t => {
  for (const target of ["settings", "config", "snapshot"]) {
    const f = fixture(t);
    guard.install({ ...f, executable: path.join(f.root, "old app") });
    const id = guard.folderKey(f.claudeDir);
    const files = { settings: path.join(f.claudeDir, "settings.json"), config: path.join(f.dataDir, "spend-warning", `${id}.json`), snapshot: path.join(f.dataDir, "spend-warning", `capture-${id.slice(0, 12)}.sh`) };
    const preload = path.join(f.root, "race.cjs");
    fs.writeFileSync(preload, `const fs = require("node:fs"), cp = require("node:child_process"), open = fs.openSync;
      fs.openSync = (file, ...args) => { if (file === process.env.TEST_FILE) { fs.unlinkSync(file); cp.execFileSync("mkfifo", [file]); } return open(file, ...args); };`);
    const code = "const guard = require(process.argv[1]); try { guard.refresh(JSON.parse(process.argv[2])); } catch {}";
    const env = { ...process.env, HOME: f.root, USERPROFILE: f.root, TEST_FILE: target === "settings" ? fs.realpathSync(files[target]) : files[target] };
    const run = spawnSync(process.execPath, ["--require", preload, "-e", code, f.script, JSON.stringify(f)], { env, timeout: 1500 });
    assert.equal(run.error, undefined, target);
    assert.equal(run.status, 0, target);
    assert.equal(fs.lstatSync(files[target]).isFIFO(), true, target);
  }
});

test("refresh rejects a FIFO bridge state without blocking", mkfifo, t => {
  const f = fixture(t);
  const bridge = require("../desktop/statusline.cjs");
  bridge.install(f);
  guard.install({ ...f, executable: path.join(f.root, "old app") });
  const state = path.join(f.dataDir, "statusline", fs.readdirSync(path.join(f.dataDir, "statusline")).find(name => name.startsWith("state-")));
  fs.rmSync(state);
  assert.equal(spawnSync("mkfifo", [state]).status, 0);
  const code = "const guard = require(process.argv[1]); guard.refresh(JSON.parse(process.argv[2]));";
  const run = spawnSync(process.execPath, ["-e", code, f.script, JSON.stringify(f)], { env: { ...process.env, HOME: f.root, USERPROFILE: f.root }, timeout: 1500 });
  assert.equal(run.error, undefined);
  assert.equal(run.status, 0);
  assert.equal(fs.lstatSync(state).isFIFO(), true);
});
