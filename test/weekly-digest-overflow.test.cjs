"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { openLedger } = require("../desktop/ledger.cjs");
const { weeklyDigestFilename } = require("../desktop/export.cjs");
const { runCli, settingsSaver } = require("./weekly-digest-test-support.cjs");

function fixture(t, first, second) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-overflow-"));
  let cleanup = () => {};
  t.after(() => { cleanup(); rmSync(dir, { recursive: true, force: true }); });
  const home = join(dir, "home");
  mkdirSync(home);
  const ledger = openLedger(join(dir, "usage.sqlite"));
  try {
    const now = new Date();
    now.setHours(12, 0, 0, 0);
    now.setDate(now.getDate() - (now.getDay() || 7));
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    ledger.insert([{ source: "codex", at: yesterday.toISOString(), ...first }, { source: "codex", at: now.toISOString(), ...second }]);
  } finally { ledger.close(); }
  return { dir, home, setCleanup: fn => { cleanup = fn; } };
}

test("CLI rejects cross-day unsafe counts and infinite costs without replacing files", t => {
  for (const field of ["input", "cached", "output"]) {
    const { dir, home } = fixture(t, { [field]: Number.MAX_SAFE_INTEGER }, { [field]: 1 });
    for (const html of [false, true]) {
      const file = join(dir, weeklyDigestFilename(new Date(), html));
      writeFileSync(file, "existing");
      const result = runCli(dir, home, html);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Digest count exceeds the safe integer range/);
      assert.equal(readFileSync(file, "utf8"), "existing");
    }
  }
  const { dir, home } = fixture(t, { input: 1, knownCost: 1e308 }, { input: 1, knownCost: 1e308 });
  const file = join(dir, weeklyDigestFilename());
  writeFileSync(file, "existing");
  const result = runCli(dir, home);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Digest cost exceeds the finite range/);
  assert.equal(readFileSync(file, "utf8"), "existing");
});

test("CLI retains the largest safe cross-day token subtotal", t => {
  const { dir, home } = fixture(t, { input: Number.MAX_SAFE_INTEGER - 10 }, { input: 10 });
  const result = runCli(dir, home);
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(join(dir, weeklyDigestFilename()), "utf8"), /Input tokens: 9007199254740991\n/);
});

test("Settings preserves an existing file when weekly aggregation overflows", async t => {
  const { dir, home, setCleanup } = fixture(t, { input: Number.MAX_SAFE_INTEGER }, { input: 1 });
  const call = await settingsSaver(dir, home, setCleanup);
  for (const html of [false, true]) {
    const file = join(dir, `existing.${html ? "html" : "md"}`);
    writeFileSync(file, "existing");
    await assert.rejects(call({ canceled: false, filePath: file }), /Digest count exceeds the safe integer range/);
    assert.equal(readFileSync(file, "utf8"), "existing");
  }
});
