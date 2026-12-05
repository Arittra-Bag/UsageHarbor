"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { openLedger } = require("../desktop/ledger.cjs");
const query = require("../desktop/query.cjs");
const { weeklyDigest } = require("../desktop/export.cjs");

test("weekly digest aggregates only the selected local week and omits identifiers", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-digest-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  const now = new Date();
  const old = new Date(now); old.setDate(old.getDate() - 8);
  ledger.insert([
    { source: "codex", at: now.toISOString(), project: "/sample/private", session: "private-id", model: "private@example.test", input: 100, cached: 20, output: 10, knownCost: 2 },
    { source: "codex", at: old.toISOString(), input: 999, knownCost: 8 },
  ]);
  ledger.close();
  const db = query.open(dir);
  try {
    for (const html of [false, true]) {
      const text = weeklyDigest(db, { now, html });
      assert.match(text, /Input tokens: 100/);
      assert.match(text, /Priced cost at API rates \(USD\): 2/);
      assert.doesNotMatch(text, /private|example|999|\$8/);
      if (html) assert.match(text, /<!doctype html>/);
    }
  } finally { db.close(); }
  const run = args => spawnSync(process.execPath, [join(__dirname, "../cli/usage-harbor.cjs"), ...args], {
    cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, NODE_NO_WARNINGS: "1" },
  });
  for (const [args, name] of [[['digest', '--week'], 'usage-harbor-weekly-digest.md'], [['digest', '--week', '--html'], 'usage-harbor-weekly-digest.html']]) {
    const result = run(args);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(readFileSync(join(dir, name), 'utf8'), /private|example/);
    assert.equal(run(args).status, 1);
  }
  assert.equal(run(['digest']).status, 2);
  assert.equal(run(['digest', '--week', '--json']).status, 2);
});


test("weekly digest uses inclusive local calendar boundaries across daylight saving", t => {
  const previousZone = process.env.TZ;
  process.env.TZ = "America/New_York";
  t.after(() => { if (previousZone === undefined) delete process.env.TZ; else process.env.TZ = previousZone; });
  const dir = mkdtempSync(join(tmpdir(), "harbor-digest-boundary-"));
  let db;
  t.after(() => { db?.close(); rmSync(dir, { recursive: true, force: true }); });
  const ledger = openLedger(join(dir, "usage.sqlite"));
  const rows = [
    ["2026-03-05T04:59:59.999Z", 1000],
    ["2026-03-05T05:00:00.000Z", 1],
    ["2026-03-12T03:59:59.999Z", 10],
    ["2026-03-12T04:00:00.000Z", 10000],
  ];
  ledger.insert(rows.map(([at, input]) => ({ source: "codex", at, input, knownCost: 1 })));
  ledger.close();
  db = query.open(dir);
  const text = weeklyDigest(db, { now: new Date("2026-03-11T04:30:00.000Z") });
  assert.equal(text, "# Usage Harbor weekly digest (2026-03-05 to 2026-03-11)\n\n- Input tokens: 11\n- Cached tokens: 0\n- Output tokens: 0\n- Priced cost at API rates (USD): 2\n- Unpriced calls: 0\n");
  const html = weeklyDigest(db, { now: new Date("2026-03-11T04:30:00.000Z"), html: true });
  assert.equal(html, '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Usage Harbor weekly digest (2026-03-05 to 2026-03-11)</title></head><body><h1>Usage Harbor weekly digest (2026-03-05 to 2026-03-11)</h1><ul><li>Input tokens: 11</li><li>Cached tokens: 0</li><li>Output tokens: 0</li><li>Priced cost at API rates (USD): 2</li><li>Unpriced calls: 0</li></ul></body></html>\n');
});
