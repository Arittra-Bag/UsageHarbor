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
  assert.equal(saveWeeklyDigest(dir, { digestAuto: true, digestFolder: folder }, now), false);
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


test("a partial write leaves no published digest and can be retried", t => {
  const fs = require("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "harbor-partial-")), folder = join(dir, "reports");
  mkdirSync(folder);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite")); ledger.close();
  const id = require.resolve("../desktop/weekly-digest.cjs"), write = fs.writeFileSync;
  fs.writeFileSync = (path, data, options) => {
    write(path, String(data).slice(0, 12), options);
    const error = new Error("disk full"); error.code = "ENOSPC"; throw error;
  };
  delete require.cache[id];
  try {
    const { saveWeeklyDigest: interrupted } = require(id);
    assert.throws(() => interrupted(dir, { digestAuto: true, digestFolder: folder }), /disk full/);
  } finally { fs.writeFileSync = write; delete require.cache[id]; }
  const file = join(folder, weeklyDigestFilename());
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(fs.readdirSync(folder), []);
  assert.equal(require(id).saveWeeklyDigest(dir, { digestAuto: true, digestFolder: folder }), true);
  assert.match(readFileSync(file, "utf8"), /Token counts are known subtotals/);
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

test("a file created during publication is never replaced", t => {
  const fs = require("node:fs"), dir = mkdtempSync(join(tmpdir(), "harbor-race-"));
  const folder = join(dir, "reports"); mkdirSync(folder);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite")); ledger.close();
  const id = require.resolve("../desktop/weekly-digest.cjs"), link = fs.linkSync;
  fs.linkSync = (temporary, file) => { writeFileSync(file, "existing"); return link(temporary, file); };
  delete require.cache[id];
  try {
    assert.equal(require(id).saveWeeklyDigest(dir, { digestAuto: true, digestFolder: folder }), false);
  } finally { fs.linkSync = link; delete require.cache[id]; }
  assert.equal(readFileSync(join(folder, weeklyDigestFilename()), "utf8"), "existing");
  assert.equal(fs.readdirSync(folder).length, 1);
});
