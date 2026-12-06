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
