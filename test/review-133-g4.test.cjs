"use strict";
// Regression tests for the release 2.3.0 review: the status-line bridge, folder sync snapshots, the weekly digest
// and the summary export. Every path is a temp dir.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");
const statusline = require("../desktop/statusline.cjs");
const { writeDeviceSnapshot, deviceHash } = require("../desktop/sync.cjs");
const { formatJsonSummary, formatMarkdownSummary } = require("../desktop/export.cjs");
const { openLedger } = require("../desktop/ledger.cjs");
const { weeklyDigestFilename } = require("../desktop/export.cjs");
const { settingsSaver } = require("./weekly-digest-test-support.cjs");

const posix = { skip: process.platform === "win32" && "symlinks need extra rights on Windows" };
const sha = text => createHash("sha256").update(text).digest("hex");
const ORIGINAL = '{"theme":"dark","statusLine":{"type":"command","command":"echo mine"}}';

function root(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "harbor-r133-g4-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// What a 2.2.0 install through a folder symlink left behind: the id of the lexical path in the command and state.
function legacyInstall(claudeDir, dataDir, stateFor = join(claudeDir, "settings.json")) {
  const settingsFile = join(claudeDir, "settings.json");
  const id = sha(resolve(settingsFile)).slice(0, 12);
  const dir = join(dataDir, "statusline");
  fs.mkdirSync(dir, { recursive: true });
  const settings = JSON.parse(ORIGINAL);
  const previous = settings.statusLine;
  settings.statusLine = { type: "command", command: `sh '${join(dir, "usage-harbor-statusline.sh")}' ${id}` };
  const data = JSON.stringify(settings, null, 2) + "\n";
  fs.copyFileSync(settingsFile, settingsFile + ".usage-harbor-backup");
  fs.writeFileSync(settingsFile, data);
  fs.writeFileSync(join(dir, `state-${id}.json`), JSON.stringify({ settingsFile: stateFor, had: true, previous, wrote: sha(data), created: false }));
  fs.writeFileSync(join(dir, `previous-${id}.txt`), previous.command);
  return { id, dir };
}

test("undo never restores another folder's backup through a repointed folder symlink", posix, t => {
  const dir = root(t), dataDir = join(dir, "data");
  const oldDir = join(dir, "old"), newDir = join(dir, "new"), alias = join(dir, "alias");
  fs.mkdirSync(oldDir); fs.mkdirSync(newDir);
  fs.writeFileSync(join(oldDir, "settings.json"), ORIGINAL);
  fs.symlinkSync(oldDir, alias);
  statusline.install({ claudeDir: alias, dataDir, platform: "darwin" });
  // The alias now points at a folder with its own backup.
  fs.writeFileSync(join(newDir, "settings.json.usage-harbor-backup"), '{"other":"folder"}');
  fs.unlinkSync(alias);
  fs.symlinkSync(newDir, alias);
  statusline.uninstall({ claudeDir: oldDir, dataDir });
  assert.equal(fs.readFileSync(join(oldDir, "settings.json"), "utf8"), ORIGINAL);
  assert.equal(fs.readFileSync(join(newDir, "settings.json.usage-harbor-backup"), "utf8"), '{"other":"folder"}');
  assert.equal(fs.existsSync(join(oldDir, "settings.json.usage-harbor-backup")), false);
});

test("undo through a repointed folder symlink leaves the other folder's backup alone", posix, t => {
  const dir = root(t), dataDir = join(dir, "data");
  const orig = join(dir, "orig"), other = join(dir, "other"), alias = join(dir, "alias");
  fs.mkdirSync(orig); fs.mkdirSync(other);
  fs.writeFileSync(join(orig, "settings.json"), ORIGINAL);
  fs.writeFileSync(join(other, "settings.json"), '{"other":"settings"}');
  fs.writeFileSync(join(other, "settings.json.usage-harbor-backup"), '{"other":"folder"}');
  fs.symlinkSync(orig, alias);
  statusline.install({ claudeDir: alias, dataDir, platform: "darwin" });
  fs.unlinkSync(alias);
  fs.symlinkSync(other, alias);
  // A stale "on" alias row turned off: the folder behind it now has no bridge and no state of this install.
  statusline.uninstall({ claudeDir: alias, dataDir });
  assert.equal(fs.readFileSync(join(other, "settings.json.usage-harbor-backup"), "utf8"), '{"other":"folder"}');
  assert.equal(fs.readFileSync(join(other, "settings.json"), "utf8"), '{"other":"settings"}');
  // The install in orig is still whole, so Undo through orig still puts the original back.
  assert.equal(fs.existsSync(join(orig, "settings.json.usage-harbor-backup")), true);
  statusline.uninstall({ claudeDir: orig, dataDir });
  assert.equal(fs.readFileSync(join(orig, "settings.json"), "utf8"), ORIGINAL);
  assert.equal(fs.existsSync(join(orig, "settings.json.usage-harbor-backup")), false);
});

test("undo of a bridge installed before the upgrade uses its old saved state", posix, t => {
  const dir = root(t), dataDir = join(dir, "data"), real = join(dir, "real"), alias = join(dir, "alias");
  fs.mkdirSync(real);
  fs.writeFileSync(join(real, "settings.json"), ORIGINAL);
  fs.symlinkSync(real, alias);
  const { id, dir: stateDir } = legacyInstall(alias, dataDir);
  statusline.uninstall({ claudeDir: alias, dataDir });
  // Byte for byte: the compact original comes back, not a reformatted copy.
  assert.equal(fs.readFileSync(join(real, "settings.json"), "utf8"), ORIGINAL);
  assert.equal(fs.existsSync(join(stateDir, `state-${id}.json`)), false);
  assert.equal(fs.existsSync(join(stateDir, `previous-${id}.txt`)), false);
});

test("undo ignores an old saved state that belongs to another settings file", posix, t => {
  const dir = root(t), dataDir = join(dir, "data"), real = join(dir, "real"), alias = join(dir, "alias");
  fs.mkdirSync(real);
  fs.writeFileSync(join(real, "settings.json"), ORIGINAL);
  fs.symlinkSync(real, alias);
  const { id, dir: stateDir } = legacyInstall(alias, dataDir, join(dir, "elsewhere", "settings.json"));
  statusline.uninstall({ claudeDir: alias, dataDir });
  // The previous status line still comes back from the backup, and the other file's state stays.
  assert.equal(JSON.parse(fs.readFileSync(join(real, "settings.json"), "utf8")).statusLine.command, "echo mine");
  assert.equal(fs.existsSync(join(stateDir, `state-${id}.json`)), true);
});

const stalePayload = (now, extra = {}) => JSON.stringify({ ...extra, rate_limits: {
  five_hour: { used_percentage: 99, resets_at: Math.floor((now + 3600000) / 1000) } } });

function age(file, now) {
  const at = new Date(now - 6 * 3600000);
  fs.utimesSync(file, at, at);
}

test("stale readings match the id the installed bridge passes, even an old one", posix, t => {
  const dir = root(t), dataDir = join(dir, "data"), real = join(dir, "real"), alias = join(dir, "alias");
  fs.mkdirSync(real);
  fs.writeFileSync(join(real, "settings.json"), ORIGINAL);
  fs.symlinkSync(real, alias);
  const { id, dir: stateDir } = legacyInstall(alias, dataDir);
  const now = Date.now(), file = join(stateDir, `latest-${id}.json`);
  fs.writeFileSync(file, stalePayload(now, { transcript_path: join(alias, "projects", "p", "s.jsonl") }));
  age(file, now);
  const stale = statusline.readStale(dataDir, [{ dir: alias, isDefault: true }], now);
  assert.deepEqual(stale.map(row => [row.folder, row.windows]), [[alias, ["5 hour"]]]);
  // The transcript still pins the home: the same file is never moved to another folder.
  assert.deepEqual(statusline.readStale(dataDir, [{ dir: join(dir, "other"), isDefault: true }], now), []);
});

test("a stale reading without a transcript path goes to the folder whose bridge sent it", t => {
  const dir = root(t), dataDir = join(dir, "data");
  const first = { dir: join(dir, "first"), isDefault: true }, second = { dir: join(dir, "second"), isDefault: true };
  for (const home of [first, second]) statusline.install({ claudeDir: home.dir, dataDir, platform: "darwin" });
  const id = JSON.parse(fs.readFileSync(join(second.dir, "settings.json"), "utf8")).statusLine.command.split(" ").at(-1);
  const now = Date.now(), file = join(dataDir, "statusline", `latest-${id}.json`);
  fs.writeFileSync(file, stalePayload(now));
  age(file, now);
  assert.deepEqual(statusline.readStale(dataDir, [first, second], now).map(row => row.folder), [second.dir]);
});

test("snapshot temp files never write through a planted link", posix, t => {
  const dir = root(t), syncDir = join(dir, "sync"), victim = join(dir, "victim.txt");
  fs.mkdirSync(syncDir);
  fs.writeFileSync(victim, "keep");
  const file = join(syncDir, `usage-harbor-${deviceHash("device")}.json`);
  fs.symlinkSync(victim, `${file}.next-${process.pid}`);
  writeDeviceSnapshot(syncDir, { deviceId: "device", label: "Mac", report30d: {} });
  assert.equal(fs.readFileSync(victim, "utf8"), "keep");
  assert.equal(fs.lstatSync(file).isFile(), true);
  assert.deepEqual(fs.readdirSync(syncDir).filter(name => name.includes(".next-") && !name.endsWith(`-${process.pid}`)), []);
});

const relayTools = [
  { id: "relay:alice@secret.corp", name: "alice@secret.corp", cost: 3, calls: 2 },
  { id: "codex", name: "Codex", cost: 4, calls: 5 },
  { id: "relay:/Users/alice/app", name: "/Users/alice/app", cost: 2, calls: 1 },
];

test("summaries and device snapshots count relay clients as one Relay row", t => {
  const report = { range: 30, totals: { cost: 9, calls: 8 }, tools: relayTools };
  for (const out of [formatMarkdownSummary(report), formatJsonSummary(report)]) {
    assert.ok(!out.includes("alice"));
  }
  assert.deepEqual(JSON.parse(formatJsonSummary(report)).tools, [
    { id: "relay", name: "Relay", cost: 5, calls: 3 }, { id: "codex", name: "Codex", cost: 4, calls: 5 }]);
  const syncDir = root(t);
  const { file } = writeDeviceSnapshot(syncDir, { deviceId: "device", label: "Mac", report30d: { tools: relayTools } });
  const text = fs.readFileSync(file, "utf8");
  assert.ok(!text.includes("alice"));
  assert.deepEqual(JSON.parse(text).byTool[0], { id: "relay", name: "Relay", cost: 5, calls: 3 });
});

test("summaries keep a limit reading's snapshot status", () => {
  const report = { range: 30, totals: {}, limits: {
    claude: { kind: "actual", name: "5 hour", usedPercent: 64, usedSince: true, observedAt: "2026-03-01T10:00:00.000Z", windows: [] },
    codex: { kind: "actual", name: "weekly", usedPercent: 20, usedSince: false, observedAt: "2026-03-01T11:00:00.000Z", windows: [] },
  } };
  const json = JSON.parse(formatJsonSummary(report));
  assert.equal(json.limits.claude.usedSince, true);
  assert.equal(json.limits.claude.observedAt, "2026-03-01T10:00:00.000Z");
  const md = formatMarkdownSummary(report);
  assert.match(md, /Claude \(5 hour\):\*\* 64% used at last reading, more was used since/);
  assert.match(md, /Codex \(weekly\):\*\* 20% used\n/);
});

test("the weekly digest still saves in a folder without hard links and never replaces a file", t => {
  const dir = root(t), folder = join(dir, "reports");
  fs.mkdirSync(folder);
  const ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.insert([{ source: "codex", at: new Date(2026, 2, 4, 12).toISOString(), input: 42 }]);
  ledger.close();
  const id = require.resolve("../desktop/weekly-digest.cjs"), link = fs.linkSync;
  delete require.cache[id];
  fs.linkSync = () => { throw Object.assign(new Error("not supported"), { code: "ENOTSUP" }); };
  let saveWeeklyDigest;
  try { ({ saveWeeklyDigest } = require(id)); } finally { fs.linkSync = link; delete require.cache[id]; }
  const now = new Date(2026, 2, 11, 12), file = join(folder, weeklyDigestFilename(now));
  assert.equal(saveWeeklyDigest(dir, { digestAuto: true, digestFolder: folder }, now), true);
  assert.match(fs.readFileSync(file, "utf8"), /Input tokens: 42/);
  assert.deepEqual(fs.readdirSync(folder), [weeklyDigestFilename(now)]);
  fs.writeFileSync(file, "preserve me");
  assert.equal(saveWeeklyDigest(dir, { digestAuto: true, digestFolder: folder }, now), true);
  assert.equal(fs.readFileSync(file, "utf8"), "preserve me");
});

function digestSetup(t) {
  const dir = root(t), folder = join(dir, "reports");
  fs.mkdirSync(folder);
  const ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.insert([{ source: "codex", at: new Date(2026, 2, 4, 12).toISOString(), input: 42 }]);
  ledger.close();
  const now = new Date(2026, 2, 11, 12), name = weeklyDigestFilename(now);
  const settings = { digestAuto: true, digestFolder: folder };
  // The full digest text, taken from a clean save in a scratch folder.
  const scratch = join(dir, "scratch");
  fs.mkdirSync(scratch);
  require("../desktop/weekly-digest.cjs").saveWeeklyDigest(dir, { digestAuto: true, digestFolder: scratch }, now);
  const text = fs.readFileSync(join(scratch, name));
  // The scratch save gave this install its writer id, and its temporary files carry it.
  const { writer } = JSON.parse(fs.readFileSync(join(dir, "weekly-digest.json"), "utf8"));
  return { dir, folder, now, name, settings, text, writer, file: join(folder, name), temporary: join(folder, `.${name}.${writer}.usage-harbor.tmp`) };
}

// What a save that stopped an hour ago left behind.
function leave(file, data) {
  fs.writeFileSync(file, data);
  const at = new Date(Date.now() - 3600000);
  fs.utimesSync(file, at, at);
}

// Loads the digest module with some file system calls replaced, as a folder without hard links or a failing disk has.
function loadWith(patch) {
  const id = require.resolve("../desktop/weekly-digest.cjs"), before = {};
  for (const key of Object.keys(patch)) { before[key] = fs[key]; fs[key] = patch[key]; }
  delete require.cache[id];
  try { return require(id).saveWeeklyDigest; } finally { Object.assign(fs, before); delete require.cache[id]; }
}
const withoutLinks = () => loadWith({ linkSync: () => { throw Object.assign(new Error("not supported"), { code: "ENOTSUP" }); } });
const numbered = name => name.replace(/\.md$/, " (2).md");

test("a save stopped after its temporary file is written still publishes the digest next time", t => {
  const { dir, folder, now, name, settings, text, file, temporary } = digestSetup(t);
  const { saveWeeklyDigest } = require("../desktop/weekly-digest.cjs");
  const notes = join(folder, "notes.md"), unrelated = Buffer.from("someone else's notes\n");
  fs.writeFileSync(notes, unrelated);
  // What a stop between the temporary write and the publish leaves behind.
  leave(temporary, text);
  assert.equal(saveWeeklyDigest(dir, settings, now), true);
  assert.deepEqual(fs.readFileSync(file), text);
  assert.deepEqual(fs.readFileSync(notes), unrelated);
  assert.deepEqual(fs.readdirSync(folder).sort(), [name, "notes.md"].sort());
});

// After a save stopped with a whole temporary digest, another file took the digest name: empty, or the digest's
// first bytes. Neither proves the file is ours, so it stays byte for byte and the digest goes next to it.
for (const [label, part] of [["an empty file", 0], ["a file holding the digest's first bytes", 20]]) {
  for (const links of [true, false]) {
    test(`${label} at the digest name stays and the digest is still saved${links ? "" : " without hard links"}`, t => {
      const { dir, folder, now, name, settings, text, file, temporary } = digestSetup(t);
      const saveWeeklyDigest = links ? require("../desktop/weekly-digest.cjs").saveWeeklyDigest : withoutLinks();
      const theirs = text.subarray(0, part);
      leave(temporary, text);
      fs.writeFileSync(file, theirs);
      assert.equal(saveWeeklyDigest(dir, settings, now), true);
      assert.deepEqual(fs.readFileSync(file), theirs);
      assert.deepEqual(fs.readFileSync(join(folder, numbered(name))), text);
      assert.deepEqual(fs.readdirSync(folder).sort(), [name, numbered(name)].sort());
      // The digest for this week is saved, so a later start adds no copy and stops retrying.
      assert.equal(saveWeeklyDigest(dir, settings, now), true);
      assert.deepEqual(fs.readdirSync(folder).sort(), [name, numbered(name)].sort());
    });
  }
}

test("this install's temporary digest of an earlier week is removed and another install's stays, whatever its age", t => {
  const { dir, folder, now, name, settings, writer } = digestSetup(t);
  const { saveWeeklyDigest } = require("../desktop/weekly-digest.cjs");
  const earlier = `.${weeklyDigestFilename(new Date(2026, 2, 4, 12))}.${writer}.usage-harbor.tmp`;
  const theirs = `.${weeklyDigestFilename(new Date(2026, 1, 25, 12))}.0f6e2a51-0000-4000-8000-000000000000.usage-harbor.tmp`;
  fs.writeFileSync(join(folder, earlier), "old week");
  leave(join(folder, theirs), "another install's save");
  assert.equal(saveWeeklyDigest(dir, settings, now), true);
  assert.deepEqual(fs.readdirSync(folder).sort(), [name, theirs].sort());
});

test("a writer paused for an hour keeps its temporary digest and still publishes", t => {
  const { dir, folder, now, name, settings, text, file } = digestSetup(t);
  // A second install with its own data folder saves into the same folder.
  const other = join(dir, "other");
  fs.mkdirSync(other);
  fs.copyFileSync(join(dir, "usage.sqlite"), join(other, "usage.sqlite"));
  const link = fs.linkSync;
  let paused = true, kept = null;
  const pausing = loadWith({ linkSync: (temporary, target) => {
    if (paused) {
      // This install pauses after writing its temporary file, and the first install saves in the meantime.
      paused = false;
      const at = new Date(Date.now() - 3600000);
      fs.utimesSync(temporary, at, at);
      assert.equal(require("../desktop/weekly-digest.cjs").saveWeeklyDigest(dir, settings, now), true);
      kept = fs.existsSync(temporary);
    }
    return link(temporary, target);
  } });
  assert.equal(pausing(other, settings, now), true);
  assert.equal(kept, true);
  assert.deepEqual(fs.readFileSync(file), text);
  assert.deepEqual(fs.readFileSync(join(folder, numbered(name))), text);
  assert.deepEqual(fs.readdirSync(folder).sort(), [name, numbered(name)].sort());
});

const failingCopy = (onFail = () => {}, extra = {}) => {
  const fsync = fs.fsyncSync;
  let calls = 0;
  return loadWith({
    linkSync: () => { throw Object.assign(new Error("not supported"), { code: "ENOTSUP" }); },
    // The temporary file syncs, then the copy fails.
    fsyncSync: fd => {
      if (++calls !== 2) return fsync(fd);
      onFail();
      throw Object.assign(new Error("i/o error"), { code: "EIO" });
    },
    ...extra,
  });
};

test("a failed copy without hard links empties only its own file and never removes a file by name", t => {
  const { dir, folder, now, name, settings, text, file } = digestSetup(t);
  const theirs = Buffer.from("someone else's notes\n");
  fs.writeFileSync(file, theirs);
  assert.throws(() => failingCopy()(dir, settings, now), /i\/o error/);
  assert.deepEqual(fs.readFileSync(file), theirs);
  // The copy that failed stays empty at its name, and the next save goes next to it.
  assert.equal(fs.readFileSync(join(folder, numbered(name)), "utf8"), "");
  assert.equal(withoutLinks()(dir, settings, now), true);
  assert.deepEqual(fs.readFileSync(join(folder, name.replace(/\.md$/, " (3).md"))), text);
});

const openReplace = { skip: process.platform === "win32" && "Windows does not let another file replace one that is still open" };

test("a file that replaced the target during a failed copy stays byte for byte", openReplace, t => {
  const { dir, folder, now, name, settings, file } = digestSetup(t);
  const theirs = Buffer.from("written by another program\n"), other = join(folder, "other.md");
  // Folders whose files all report inode 0 cannot tell the replacement from the save's own file.
  const lstat = fs.lstatSync;
  const failing = failingCopy(() => { fs.writeFileSync(other, theirs); fs.renameSync(other, file); }, {
    fstatSync: () => ({ ino: 0 }),
    lstatSync: (path, options) => { const info = lstat(path, options); if (path === file && info) info.ino = 0; return info; },
  });
  assert.throws(() => failing(dir, settings, now), /i\/o error/);
  assert.deepEqual(fs.readFileSync(file), theirs);
  assert.deepEqual(fs.readdirSync(folder), [name]);
});

test("a save never removes or publishes another machine's temporary digest that is still being written", t => {
  const { dir, folder, now, name, settings, text, file } = digestSetup(t);
  const { saveWeeklyDigest } = require("../desktop/weekly-digest.cjs");
  const busy = join(folder, `.${name}.usage-harbor.tmp`), theirs = Buffer.from("other totals\n");
  fs.writeFileSync(busy, theirs);
  assert.equal(saveWeeklyDigest(dir, settings, now), true);
  assert.deepEqual(fs.readFileSync(file), text);
  assert.deepEqual(fs.readFileSync(busy), theirs);
  assert.deepEqual(fs.readdirSync(folder).sort(), [name, `.${name}.usage-harbor.tmp`].sort());
});

test("the pending digest stays pending when a save wrote no digest", async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "harbor-r133-g4-"))), home = join(dir, "home"), folder = join(dir, "reports");
  let cleanup = () => {};
  // The app's ledger closes before its folder goes, or Windows cannot remove it.
  t.after(() => { cleanup(); fs.rmSync(dir, { recursive: true, force: true }); });
  fs.mkdirSync(home);
  // The chosen folder is gone at the first save, for example an unplugged drive.
  const file = join(folder, weeklyDigestFilename());
  const call = await settingsSaver(dir, home, fn => { cleanup = fn; }, { settings: { digestAuto: true, digestFolder: folder } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fs.existsSync(folder), false);
  fs.mkdirSync(folder);
  await call.importNow();
  assert.match(fs.readFileSync(file, "utf8"), /Usage Harbor weekly digest/);
});
