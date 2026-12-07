"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const statusline = require("../desktop/statusline.cjs");

const posix = { skip: process.platform === "win32" && "POSIX script" };
const NOW = Date.parse("2026-03-01T12:00:00Z");
const epoch = iso => Date.parse(iso) / 1000;

function folders(t, name = "harbor statusline ") {
  const root = mkdtempSync(join(tmpdir(), name));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const claudeDir = join(root, "claude config");
  const dataDir = join(root, "Application Support", "Usage Harbor");
  return { root, claudeDir, dataDir, settingsFile: join(claudeDir, "settings.json") };
}

const readJson = file => JSON.parse(readFileSync(file, "utf8"));
const payload = (rateLimits) => JSON.stringify({
  session_id: "session-fixture", cost: { total_cost_usd: 1.25 }, model: { display_name: "Fixture" },
  ...(rateLimits ? { rate_limits: rateLimits } : {}),
}, null, 2);

function run(settingsFile, input) {
  return execFileSync("sh", ["-c", readJson(settingsFile).statusLine.command], { input, encoding: "utf8", timeout: 5000 });
}

test("install creates a missing settings file and uninstall removes it again", t => {
  const f = folders(t);
  const result = statusline.install({ ...f, platform: "darwin" });
  assert.deepEqual(result, { installed: true, previous: null, settingsFile: f.settingsFile, error: null });
  const settings = readJson(f.settingsFile);
  assert.equal(settings.statusLine.type, "command");
  // The test host's own separator appears in the path, so either slash is accepted.
  assert.match(settings.statusLine.command, /^sh '.*Application Support[\\/]Usage Harbor[\\/]statusline[\\/]usage-harbor-statusline\.sh' [0-9a-f]{12}$/);
  assert.equal(existsSync(f.settingsFile + ".usage-harbor-backup"), false);

  assert.deepEqual(statusline.uninstall(f), { installed: false, previous: null, settingsFile: f.settingsFile, error: null });
  assert.equal(existsSync(f.settingsFile), false);
  // A key added since the install keeps the file, and only our key goes.
  statusline.install({ ...f, platform: "darwin" });
  writeFileSync(f.settingsFile, JSON.stringify({ ...readJson(f.settingsFile), theme: "dark" }));
  statusline.uninstall(f);
  assert.deepEqual(readJson(f.settingsFile), { theme: "dark" });
});

test("uninstall puts an untouched settings file back byte for byte and leaves no backup", t => {
  const f = folders(t);
  mkdirSync(f.claudeDir, { recursive: true });
  for (const original of ['{"model":"opus","n":1.0,"s":"\\u00e9"}', '\ufeff{\r\n  "env": {"A": "b"}\r\n}\r\n']) {
    writeFileSync(f.settingsFile, original);
    statusline.install({ ...f, platform: "darwin" });
    statusline.uninstall(f);
    assert.equal(readFileSync(f.settingsFile, "utf8"), original);
    assert.equal(existsSync(f.settingsFile + ".usage-harbor-backup"), false);
  }
});

test("install keeps other keys, indentation and the previous status line, uninstall restores it exactly", t => {
  const f = folders(t);
  mkdirSync(f.claudeDir, { recursive: true });
  const previous = { type: "command", command: "printf 'theirs %s' \"$(cat | wc -c | tr -d ' ')\"", padding: 1 };
  const original = JSON.stringify({ model: "fixture-model", statusLine: previous, permissions: { allow: ["Bash(ls)"] } }, null, "\t") + "\n";
  writeFileSync(f.settingsFile, original);

  assert.deepEqual(statusline.status(f), { installed: false, previous, settingsFile: f.settingsFile, error: null });
  const result = statusline.install({ ...f, platform: "linux" });
  assert.equal(result.installed, true);
  assert.deepEqual(result.previous, previous);
  assert.equal(readFileSync(f.settingsFile + ".usage-harbor-backup", "utf8"), original);
  const text = readFileSync(f.settingsFile, "utf8");
  assert.match(text, /^\{\n\t"model"/);
  assert.ok(text.endsWith("}\n"));
  const settings = JSON.parse(text);
  assert.deepEqual(Object.keys(settings), ["model", "statusLine", "permissions"]);
  assert.equal(settings.statusLine.padding, 1);
  assert.match(settings.statusLine.command, /usage-harbor-statusline/);

  // The user changes another key while installed; uninstall keeps that change.
  writeFileSync(f.settingsFile, JSON.stringify({ ...settings, model: "changed" }, null, "\t") + "\n");
  statusline.uninstall(f);
  assert.deepEqual(readJson(f.settingsFile), { model: "changed", statusLine: previous, permissions: { allow: ["Bash(ls)"] } });
  assert.equal(readdirSync(join(f.dataDir, "statusline")).some(name => /^(state|previous)-/.test(name)), false);
});

test("install twice changes nothing and never wraps itself; only a fresh install takes a backup", t => {
  const f = folders(t);
  mkdirSync(f.claudeDir, { recursive: true });
  writeFileSync(f.settingsFile, JSON.stringify({ statusLine: { type: "command", command: "echo theirs" } }));
  statusline.install({ ...f, platform: "darwin" });
  const once = readFileSync(f.settingsFile, "utf8");
  const again = statusline.install({ ...f, platform: "darwin" });
  assert.equal(readFileSync(f.settingsFile, "utf8"), once);
  assert.deepEqual(again.previous, { type: "command", command: "echo theirs" });

  statusline.uninstall(f);
  writeFileSync(f.settingsFile, JSON.stringify({ statusLine: { type: "command", command: "echo newer" } }));
  statusline.install({ ...f, platform: "darwin" });
  assert.deepEqual(readJson(f.settingsFile + ".usage-harbor-backup"), { statusLine: { type: "command", command: "echo newer" } });
  statusline.uninstall(f);
  assert.deepEqual(readJson(f.settingsFile), { statusLine: { type: "command", command: "echo newer" } });
});

test("invalid JSON or a non-object is refused and nothing changes", t => {
  const f = folders(t);
  mkdirSync(f.claudeDir, { recursive: true });
  for (const bad of ['{ "model": "x", }', "[]", "null"]) {
    writeFileSync(f.settingsFile, bad);
    const result = statusline.install({ ...f, platform: "darwin" });
    assert.equal(result.installed, false);
    assert.match(result.error, /nothing was changed/);
    assert.equal(readFileSync(f.settingsFile, "utf8"), bad);
    assert.equal(existsSync(f.settingsFile + ".usage-harbor-backup"), false);
    assert.match(statusline.uninstall(f).error, /nothing was changed/);
    assert.equal(readFileSync(f.settingsFile, "utf8"), bad);
  }
  assert.equal(existsSync(f.dataDir), false);
});

test("uninstall leaves a status line the user set after installing", t => {
  const f = folders(t);
  statusline.install({ ...f, platform: "darwin" });
  const theirs = { statusLine: { type: "command", command: "echo mine now" }, theme: "dark" };
  writeFileSync(f.settingsFile, JSON.stringify(theirs));
  statusline.uninstall(f);
  assert.deepEqual(readJson(f.settingsFile), theirs);
});

test("windows command uses PowerShell with a quoted forward slash path", t => {
  const f = folders(t);
  statusline.install({ ...f, platform: "win32" });
  const { command } = readJson(f.settingsFile).statusLine;
  assert.match(command, /^powershell -NoProfile -ExecutionPolicy Bypass -File ".*usage-harbor-statusline\.ps1" [0-9a-f]{12}$/);
  assert.ok(!command.includes("\\"));
  assert.match(readFileSync(join(f.dataDir, "statusline", "usage-harbor-statusline.ps1"), "utf8"), /usage-harbor-statusline/);
});

test("the POSIX script saves the payload and prints the percentages, chaining the previous status line", posix, t => {
  const f = folders(t, "harbor it's spaced ");
  mkdirSync(f.claudeDir, { recursive: true });
  writeFileSync(f.settingsFile, JSON.stringify({ statusLine: { type: "command", command: "printf 'theirs:'; grep -c session_id" } }));
  statusline.install({ ...f, platform: "linux" });
  const input = payload({ five_hour: { used_percentage: 23.4, resets_at: 1 }, seven_day: { resets_at: 2, used_percentage: 41.6 } });

  assert.equal(run(f.settingsFile, input), "theirs:1\n5h 23% | week 42%\n");
  const dir = join(f.dataDir, "statusline");
  // The payload is saved under the id the folder's command passes.
  const latest = join(dir, `latest-${readJson(f.settingsFile).statusLine.command.split(" ").at(-1)}.json`);
  assert.equal(readFileSync(latest, "utf8"), input);
  assert.deepEqual(readdirSync(dir).filter(name => name.startsWith("latest")), [latest.slice(dir.length + 1)]);

  statusline.uninstall(f);
  writeFileSync(f.settingsFile, JSON.stringify({}));
  statusline.install({ ...f, platform: "linux" });
  assert.equal(run(f.settingsFile, payload()), "");
  assert.equal(readJson(latest).rate_limits, undefined);
  assert.equal(run(f.settingsFile, payload({ seven_day: { used_percentage: 5, resets_at: 9 } })), "week 5%\n");
});

test("the POSIX script prints its folder's line while it is fresh", posix, t => {
  const f = folders(t);
  statusline.install({ ...f, platform: "darwin" });
  const input = payload({ five_hour: { used_percentage: 50, resets_at: 1 } });
  statusline.writeLine(f.dataDir, "today $4.20\n5h 50%", f.claudeDir);
  assert.equal(run(f.settingsFile, input), "today $4.20 5h 50%\n");

  const [line] = readdirSync(join(f.dataDir, "statusline")).filter(name => name.startsWith("line"));
  const old = new Date(Date.now() - 16 * 60000);
  utimesSync(join(f.dataDir, "statusline", line), old, old);
  assert.equal(run(f.settingsFile, input), "5h 50%\n");
  statusline.writeLine(f.dataDir, "", f.claudeDir);
  assert.deepEqual(readdirSync(join(f.dataDir, "statusline")).filter(name => name.startsWith("line")), []);
});

test("normalizePayload keeps live windows and drops expired or missing ones", () => {
  const at = new Date(NOW - 60000).toISOString();
  const value = statusline.normalizePayload({
    session_id: "session-fixture", cost: { total_cost_usd: 0.5 },
    rate_limits: {
      five_hour: { used_percentage: 12.5, resets_at: epoch("2026-03-01T14:00:00Z") },
      seven_day: { used_percentage: 70, resets_at: epoch("2026-03-01T11:00:00Z") },
    },
  }, at, NOW);
  assert.deepEqual(value, {
    at, session: "session-fixture", costUsd: 0.5, hasRateLimits: true, folder: null,
    windows: [{ name: "5 hour", usedPercent: 12.5, resetsAt: "2026-03-01T14:00:00.000Z", windowMinutes: 300 }],
  });

  const weekly = statusline.normalizePayload({ rate_limits: { seven_day: { used_percentage: 3, resets_at: epoch("2026-03-05T00:00:00Z") } } }, at, NOW);
  assert.deepEqual(weekly.windows.map(window => window.name), ["weekly"]);
  assert.equal(weekly.session, null);

  const none = statusline.normalizePayload({ cost: {} }, at, NOW);
  assert.deepEqual(none, { at, windows: [], session: null, costUsd: null, hasRateLimits: false, folder: null });

  // The transcript path names the Claude folder the session ran in, on every system.
  const folder = path => statusline.normalizePayload({ transcript_path: path }, at, NOW).folder;
  assert.equal(folder("/Users/me/.claude-work/projects/-Users-me-app/abc.jsonl"), "/Users/me/.claude-work");
  assert.equal(folder("C:\\Users\\me\\.claude\\projects\\C--app\\abc.jsonl"), "C:\\Users\\me\\.claude");
  assert.equal(folder("/tmp/elsewhere/abc.jsonl"), null);
  assert.equal(folder(42), null);

  // A six hour old reading is too old for the 5 hour window but still fine for the weekly one.
  const stale = statusline.normalizePayload({ rate_limits: {
    five_hour: { used_percentage: 9, resets_at: epoch("2026-03-01T15:00:00Z") },
    seven_day: { used_percentage: 9, resets_at: epoch("2026-03-05T00:00:00Z") },
  } }, new Date(NOW - 6 * 3600000).toISOString(), NOW);
  assert.deepEqual(stale.windows.map(window => window.name), ["weekly"]);
  assert.equal(statusline.normalizePayload(null, at, NOW), null);
});

test("readLatest reads the saved payloads and returns none without one", t => {
  const f = folders(t);
  assert.deepEqual(statusline.readLatest(f.dataDir), []);
  assert.equal(statusline.lastSeen(f.dataDir), null);
  mkdirSync(join(f.dataDir, "statusline"), { recursive: true });
  const resets = Math.floor(Date.now() / 1000) + 3600;
  writeFileSync(join(f.dataDir, "statusline", "latest.json"), payload({ five_hour: { used_percentage: 33, resets_at: resets } }));
  const [value, ...more] = statusline.readLatest(f.dataDir);
  assert.deepEqual([more, statusline.lastSeen(f.dataDir)], [[], value.at]);
  assert.equal(value.hasRateLimits, true);
  assert.equal(value.costUsd, 1.25);
  assert.deepEqual(value.windows, [{ name: "5 hour", usedPercent: 33, resetsAt: new Date(resets * 1000).toISOString(), windowMinutes: 300 }]);
  writeFileSync(join(f.dataDir, "statusline", "latest.json"), "{ broken");
  assert.deepEqual(statusline.readLatest(f.dataDir), []);
});

test("installing again repairs an entry that points at another data folder and keeps undo working", t => {
  const f = folders(t);
  mkdirSync(f.claudeDir, { recursive: true });
  writeFileSync(f.settingsFile, JSON.stringify({ statusLine: { type: "command", command: "echo mine" } }));
  const old = join(f.root, "old data");
  statusline.install({ claudeDir: f.claudeDir, dataDir: old, platform: "darwin" });
  // The app moved to a new data folder: the stale entry is ours by marker but runs the old script.
  const result = statusline.install({ ...f, platform: "darwin" });
  assert.equal(result.installed, true);
  assert.match(readJson(f.settingsFile).statusLine.command, /Application Support[\\/]Usage Harbor[\\/]statusline/);
  statusline.uninstall(f);
  assert.deepEqual(readJson(f.settingsFile).statusLine, { type: "command", command: "echo mine" });
});

test("a fresh install after an undo takes a fresh backup", t => {
  const f = folders(t);
  mkdirSync(f.claudeDir, { recursive: true });
  writeFileSync(f.settingsFile, JSON.stringify({ statusLine: { type: "command", command: "echo first" } }));
  statusline.install({ ...f, platform: "darwin" });
  statusline.uninstall(f);
  writeFileSync(f.settingsFile, JSON.stringify({ statusLine: { type: "command", command: "echo second" } }));
  statusline.install({ ...f, platform: "darwin" });
  assert.deepEqual(readJson(f.settingsFile + ".usage-harbor-backup").statusLine, { type: "command", command: "echo second" });
  // Without the saved state, undo falls back to the fresh backup, never the first statusline.
  rmSync(f.dataDir, { recursive: true, force: true });
  statusline.uninstall(f);
  assert.deepEqual(readJson(f.settingsFile).statusLine, { type: "command", command: "echo second" });
});

test("each Claude folder keeps its own pending reading and prints only a line written for it", posix, t => {
  const f = folders(t);
  const work = { claudeDir: join(f.root, "claude work"), dataDir: f.dataDir, settingsFile: join(f.root, "claude work", "settings.json") };
  for (const folder of [f, work]) statusline.install({ ...folder, platform: "darwin" });
  const resets = Math.floor(Date.now() / 1000) + 3600;
  const five = used => payload({ five_hour: { used_percentage: used, resets_at: resets } });
  // The line names the default account's limit, so main writes it for that account's folders only.
  statusline.writeLine(f.dataDir, "Today $4.20 · Claude 5 hour 86%");
  statusline.writeLine(f.dataDir, "Today $4.20 · Claude 5 hour 86%", f.claudeDir);
  // Both sessions report before the app reads again. The work session prints its own number, not the default account's.
  assert.equal(run(work.settingsFile, five(96)), "5h 96%\n");
  assert.equal(run(f.settingsFile, five(86)), "Today $4.20 · Claude 5 hour 86%\n");
  assert.deepEqual(statusline.readLatest(f.dataDir).map(reading => reading.windows[0].usedPercent).sort(), [86, 96]);
  // A line taken back from a folder is gone at once.
  statusline.writeLine(f.dataDir, "", f.claudeDir);
  assert.equal(run(f.settingsFile, five(87)), "5h 87%\n");
  // A command from before the id was passed still prints line.txt, as its script always did.
  const script = join(f.dataDir, "statusline", "usage-harbor-statusline.sh");
  assert.equal(execFileSync("sh", [script], { input: five(50), encoding: "utf8" }), "Today $4.20 · Claude 5 hour 86%\n");
  assert.deepEqual(statusline.readLatest(f.dataDir).map(reading => reading.windows[0].usedPercent).sort(), [50, 87, 96]);
});

test("a refused settings write leaves no backup or install state of that attempt", t => {
  const fs = require("node:fs");
  for (const old of [null, "old backup"]) {
    const f = folders(t);
    const backup = f.settingsFile + ".usage-harbor-backup";
    mkdirSync(f.claudeDir, { recursive: true });
    writeFileSync(f.settingsFile, '{"env":{"KEY":"secret"}}');
    if (old) writeFileSync(backup, old);
    // A copy of the module whose renames edit the settings right after the backup is put in place.
    const key = require.resolve("../desktop/statusline.cjs");
    const cached = require.cache[key];
    const rename = fs.renameSync;
    let edited = false;
    fs.renameSync = (from, to) => {
      rename(from, to);
      if (!edited && String(to).endsWith(".usage-harbor-backup")) { edited = true; writeFileSync(f.settingsFile, '{"env":{"KEY":"secret"},"model":"concurrent"}'); }
    };
    delete require.cache[key];
    let fresh;
    try { fresh = require(key); } finally { fs.renameSync = rename; require.cache[key] = cached; }
    assert.throws(() => fresh.install({ ...f, platform: "darwin" }), /Settings changed/);
    assert.equal(edited, true);
    assert.equal(existsSync(backup) && readFileSync(backup, "utf8"), old ?? false);
    assert.deepEqual(readdirSync(join(f.dataDir, "statusline")).filter(name => /^(state|previous)-/.test(name)), []);
    assert.equal(readJson(f.settingsFile).model, "concurrent");
  }
});

test("a FIFO in place of the settings, state or backup never blocks a read", { skip: process.platform === "win32" && "mkfifo" }, t => {
  const { spawnSync } = require("node:child_process");
  for (const target of ["settings", "state", "backup"]) {
    const f = folders(t);
    mkdirSync(f.claudeDir, { recursive: true });
    writeFileSync(f.settingsFile, '{"model":"sample"}');
    statusline.install({ ...f, platform: "darwin" });
    const dir = join(f.dataDir, "statusline");
    const file = { settings: f.settingsFile, state: join(dir, readdirSync(dir).find(name => name.startsWith("state-"))), backup: f.settingsFile + ".usage-harbor-backup" }[target];
    rmSync(file);
    assert.equal(spawnSync("mkfifo", [file]).status, 0);
    const code = "const b = require(process.argv[1]); const o = JSON.parse(process.argv[2]); try { b.status(o); b.uninstall(o); } catch {}";
    const run = spawnSync(process.execPath, ["-e", code, join(__dirname, "..", "desktop", "statusline.cjs"), JSON.stringify({ claudeDir: f.claudeDir, dataDir: f.dataDir })], { timeout: 1500 });
    assert.equal(run.error, undefined, target);
    assert.equal(run.status, 0, target);
  }
});
