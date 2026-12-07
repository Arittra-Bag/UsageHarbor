"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { openLedger } = require("../desktop/ledger.cjs");
const { settingsSaver } = require("./weekly-digest-test-support.cjs");
const { weeklyDigestFilename } = require("../desktop/export.cjs");
const { saveWeeklyDigest } = require("../desktop/weekly-digest.cjs");

test("automatic digest is opt-in and never overwrites an existing week", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-auto-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home"), folder = join(dir, "reports");
  mkdirSync(home); mkdirSync(folder);
  const ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.insert([{ source: "codex", at: "2026-03-04T12:00:00Z", input: 42 }]);
  ledger.close();
  const now = new Date(2026, 2, 11, 12), file = join(folder, weeklyDigestFilename(now));
  assert.equal(saveWeeklyDigest(dir, { digestAuto: false, digestFolder: folder }, now), false);
  assert.equal(saveWeeklyDigest(dir, { digestAuto: true, digestFolder: folder }, now), true);
  assert.match(readFileSync(file, "utf8"), /Input tokens: 42/);
  writeFileSync(file, "preserve me");
  // This week was already delivered, so the save is done and touches nothing.
  assert.equal(saveWeeklyDigest(dir, { digestAuto: true, digestFolder: folder }, now), true);
  assert.equal(readFileSync(file, "utf8"), "preserve me");
  assert.throws(() => saveWeeklyDigest(dir, { digestAuto: true, digestFolder: join(dir, "missing") }, now));
  assert.equal(saveWeeklyDigest(dir, { digestAuto: "true", digestFolder: folder }, now), false);
});


test("folder choice is validated and saved, and a later startup creates the digest", async t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-auto-start-"));
  const home = join(dir, "home"), folder = join(dir, "reports");
  mkdirSync(home); mkdirSync(folder);
  let cleanup = () => {};
  t.after(() => { cleanup(); rmSync(dir, { recursive: true, force: true }); });
  let call = await settingsSaver(dir, home, fn => { cleanup = fn; }, { pick: { canceled: false, filePaths: [folder] } });
  await assert.rejects(call.setting("on"), /Unknown digest setting/);
  assert.equal(await call.setting(true), true);
  let settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
  assert.equal(settings.digestAuto, true);
  assert.equal(settings.digestFolder, folder);
  cleanup();
  call = await settingsSaver(dir, home, fn => { cleanup = fn; }, { settings: { digestAuto: true, digestFolder: folder } });
  const file = join(folder, weeklyDigestFilename());
  for (let i = 0; i < 100 && !require("node:fs").existsSync(file); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.match(readFileSync(file, "utf8"), /Usage Harbor weekly digest/);
  assert.equal(await call.setting(false), false);
  settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
  assert.equal(settings.digestAuto, false);
  assert.equal(settings.digestFolder, null);
});


test("a partial write stays pending and is retried with a numbered name", t => {
  const fs = require("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "harbor-partial-")), folder = join(dir, "reports");
  mkdirSync(folder);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite")); ledger.close();
  const settings = { digestAuto: true, digestFolder: folder }, now = new Date(2026, 2, 11, 12);
  const name = weeklyDigestFilename(now), file = join(folder, name), numbered = name.replace(/\.md$/, " (2).md");
  const record = join(dir, "weekly-digest.json");
  const id = require.resolve("../desktop/weekly-digest.cjs"), write = fs.writeFileSync;
  fs.writeFileSync = (target, data, options) => {
    if (typeof target !== "number") return write(target, data, options);
    write(target, data.slice(0, 12), options);
    throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
  };
  delete require.cache[id];
  try {
    assert.throws(() => require(id).saveWeeklyDigest(dir, settings, now), { code: "ENOSPC" });
  } finally { fs.writeFileSync = write; delete require.cache[id]; }
  assert.equal(fs.existsSync(record), false);
  assert.equal(readFileSync(file, "utf8"), "");
  assert.deepEqual(fs.readdirSync(folder), [name]);
  assert.equal(saveWeeklyDigest(dir, settings, now), true);
  assert.match(readFileSync(join(folder, numbered), "utf8"), /Token counts are known subtotals/);
  assert.deepEqual(JSON.parse(readFileSync(record, "utf8")), { folder, week: name, file: numbered });
  assert.equal(readFileSync(file, "utf8"), "");
});

test("digest waits for a clean full import and retries after source and global failures", async t => {
  const fs = require("node:fs"), dir = mkdtempSync(join(tmpdir(), "harbor-retry-"));
  const home = join(dir, "home"), folder = join(dir, "reports"); mkdirSync(home); mkdirSync(folder);
  let cleanup = () => {}, attempt = 0;
  t.after(() => { cleanup(); rmSync(dir, { recursive: true, force: true }); });
  const call = await settingsSaver(dir, home, fn => { cleanup = fn; }, {
    settings: { digestAuto: true, digestFolder: folder },
    runImport: async () => {
      attempt++;
      if (attempt === 1) return { sources: [{ id: "codex", error: "unavailable" }] };
      if (attempt === 2) throw new Error("import failed");
      return { sources: [] };
    },
  });
  const file = join(folder, weeklyDigestFilename());
  while (attempt < 1) await new Promise(resolve => setTimeout(resolve, 10));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fs.existsSync(file), false);
  await call.importNow();
  assert.equal(fs.existsSync(file), false);
  await call.importNow();
  assert.equal(fs.existsSync(file), true);
});

test("a file created just before exclusive create is never replaced", t => {
  const fs = require("node:fs"), dir = mkdtempSync(join(tmpdir(), "harbor-race-"));
  const folder = join(dir, "reports"); mkdirSync(folder);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite")); ledger.close();
  const now = new Date(2026, 2, 11, 12), name = weeklyDigestFilename(now), file = join(folder, name);
  const id = require.resolve("../desktop/weekly-digest.cjs"), open = fs.openSync;
  let race = true;
  fs.openSync = (target, flags, mode) => {
    if (race && target === file && flags === "wx") {
      race = false;
      writeFileSync(file, "existing", { flag: "wx" });
    }
    return open(target, flags, mode);
  };
  delete require.cache[id];
  try {
    assert.equal(require(id).saveWeeklyDigest(dir, { digestAuto: true, digestFolder: folder }, now), true);
  } finally { fs.openSync = open; delete require.cache[id]; }
  assert.equal(readFileSync(file, "utf8"), "existing");
  assert.match(readFileSync(join(folder, name.replace(/\.md$/, " (2).md")), "utf8"), /Usage Harbor weekly digest/);
  assert.equal(fs.readdirSync(folder).length, 2);
});

test("an open app waits for another start after the week changes", async t => {
  const fs = require("node:fs"), RealDate = Date, dir = mkdtempSync(join(tmpdir(), "harbor-week-start-"));
  const home = join(dir, "home"), folder = join(dir, "reports"); mkdirSync(home); mkdirSync(folder);
  let now = new RealDate(2026, 2, 8, 12), cleanup = () => {};
  global.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now.getTime()])); }
    static now() { return now.getTime(); }
  };
  t.after(() => { cleanup(); global.Date = RealDate; rmSync(dir, { recursive: true, force: true }); });
  const call = await settingsSaver(dir, home, fn => { cleanup = fn; }, { settings: { digestAuto: true, digestFolder: folder } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fs.existsSync(join(folder, weeklyDigestFilename(now))), true);
  now = new RealDate(2026, 2, 9, 12);
  await call.importNow();
  assert.equal(fs.existsSync(join(folder, weeklyDigestFilename(now))), false);
});

test("enabling during a session waits for the next start", async t => {
  const fs = require("node:fs"), dir = mkdtempSync(join(tmpdir(), "harbor-enable-start-"));
  const home = join(dir, "home"), folder = join(dir, "reports"); mkdirSync(home); mkdirSync(folder);
  let cleanup = () => {};
  t.after(() => { cleanup(); rmSync(dir, { recursive: true, force: true }); });
  const call = await settingsSaver(dir, home, fn => { cleanup = fn; }, { pick: { canceled: false, filePaths: [folder] } });
  await new Promise(resolve => setImmediate(resolve));
  await call.setting(true);
  await call.importNow();
  assert.equal(fs.existsSync(join(folder, weeklyDigestFilename())), false);
});

test("a startup retry stays in its original week and stops when consent or folder changes", async t => {
  const fs = require("node:fs"), RealDate = Date, dir = mkdtempSync(join(tmpdir(), "harbor-retry-week-"));
  const home = join(dir, "home"), folder = join(dir, "reports"), other = join(dir, "other");
  mkdirSync(home); mkdirSync(folder); mkdirSync(other);
  let now = new RealDate(2026, 2, 8, 12), cleanup = () => {}, attempt = 0;
  global.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now.getTime()])); }
    static now() { return now.getTime(); }
  };
  t.after(() => { cleanup(); global.Date = RealDate; rmSync(dir, { recursive: true, force: true }); });
  const call = await settingsSaver(dir, home, fn => { cleanup = fn; }, {
    settings: { digestAuto: true, digestFolder: folder }, pick: { canceled: false, filePaths: [other] },
    runImport: async () => ++attempt === 1 ? { sources: [{ id: "codex", error: "unavailable" }] } : { sources: [] },
  });
  await new Promise(resolve => setImmediate(resolve));
  const original = join(folder, weeklyDigestFilename(now));
  now = new RealDate(2026, 2, 9, 12);
  await call.importNow();
  assert.equal(fs.existsSync(original), true);
  assert.equal(fs.existsSync(join(folder, weeklyDigestFilename(now))), false);
  cleanup();
  attempt = 0;
  const again = await settingsSaver(dir, home, fn => { cleanup = fn; }, {
    settings: { digestAuto: true, digestFolder: folder }, pick: { canceled: false, filePaths: [other] },
    runImport: async () => ++attempt === 1 ? { sources: [{ id: "codex", error: "unavailable" }] } : { sources: [] },
  });
  await new Promise(resolve => setImmediate(resolve));
  await again.setting(true);
  await again.importNow();
  assert.equal(fs.existsSync(join(other, weeklyDigestFilename(now))), false);
  await again.setting(false);
  await again.setting(true);
  await again.importNow();
  assert.equal(fs.existsSync(join(other, weeklyDigestFilename(now))), false);
});

test("turning off cancels a pending startup retry even if turned on again", async t => {
  const fs = require("node:fs"), dir = mkdtempSync(join(tmpdir(), "harbor-revoke-"));
  const home = join(dir, "home"), folder = join(dir, "reports"); mkdirSync(home); mkdirSync(folder);
  let cleanup = () => {}, attempt = 0;
  t.after(() => { cleanup(); rmSync(dir, { recursive: true, force: true }); });
  const call = await settingsSaver(dir, home, fn => { cleanup = fn; }, {
    settings: { digestAuto: true, digestFolder: folder }, pick: { canceled: false, filePaths: [folder] },
    runImport: async () => ++attempt === 1 ? { sources: [{ id: "codex", error: "unavailable" }] } : { sources: [] },
  });
  await new Promise(resolve => setImmediate(resolve));
  await call.setting(false);
  await call.setting(true);
  await call.importNow();
  assert.equal(fs.existsSync(join(folder, weeklyDigestFilename())), false);
});
