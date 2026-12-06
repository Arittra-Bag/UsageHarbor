"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { openLedger } = require("../desktop/ledger.cjs");
const query = require("../desktop/query.cjs");
const { weeklyDigest, weeklyDigestFilename } = require("../desktop/export.cjs");

test("weekly digest aggregates only the selected local week and omits identifiers", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-digest-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  const now = new Date();
  const last = new Date(now); last.setDate(last.getDate() - (last.getDay() || 7));
  const old = new Date(last); old.setDate(old.getDate() - 8);
  ledger.insert([
    { source: "codex", at: last.toISOString(), project: "/sample/private", session: "private-id", model: "private@example.test", input: 100, cached: 20, output: 10, knownCost: 2 },
    { source: "codex", at: old.toISOString(), input: 999, knownCost: 8 },
  ]);
  ledger.close();
  const db = query.open(dir);
  try {
    for (const html of [false, true]) {
      const text = weeklyDigest(db, { now, html });
      assert.match(text, /Input tokens: 100/);
      assert.match(text, /Priced cost at API rates \(USD\): \$2\.00/);
      assert.doesNotMatch(text, /private|example|999|\$8/);
      if (html) assert.match(text, /<!doctype html>/);
    }
  } finally { db.close(); }
  const run = args => spawnSync(process.execPath, [join(__dirname, "../cli/usage-harbor.cjs"), ...args], {
    cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, NODE_NO_WARNINGS: "1" },
  });
  for (const [args, name] of [[['digest', '--week'], weeklyDigestFilename()], [['digest', '--week', '--html'], weeklyDigestFilename(new Date(), true)]]) {
    const result = run(args);
    assert.equal(result.status, 0, result.stderr);
    const text = readFileSync(join(dir, name), 'utf8');
    assert.match(text, /Priced cost at API rates \(USD\): \$2\.00/);
    assert.doesNotMatch(text, /private|example/);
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
    ["2026-03-02T04:59:59.999Z", 1000],
    ["2026-03-02T05:00:00.000Z", 1],
    ["2026-03-09T03:59:59.999Z", 10],
    ["2026-03-09T04:00:00.000Z", 10000],
  ];
  ledger.insert(rows.map(([at, input]) => ({ source: "codex", at, input, knownCost: 1 })));
  ledger.close();
  db = query.open(dir);
  const text = weeklyDigest(db, { now: new Date("2026-03-11T04:30:00.000Z") });
  assert.equal(text, "# Usage Harbor weekly digest (2026-03-02 to 2026-03-08)\n\n- Input tokens: 11\n- Cached tokens: 0\n- Output tokens: 0\n- Priced cost at API rates (USD): $2.00\n- Unpriced calls: 0\n");
  const html = weeklyDigest(db, { now: new Date("2026-03-11T04:30:00.000Z"), html: true });
  assert.equal(html, '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Usage Harbor weekly digest (2026-03-02 to 2026-03-08)</title></head><body><h1>Usage Harbor weekly digest (2026-03-02 to 2026-03-08)</h1><ul><li>Input tokens: 11</li><li>Cached tokens: 0</li><li>Output tokens: 0</li><li>Priced cost at API rates (USD): $2.00</li><li>Unpriced calls: 0</li></ul></body></html>\n');
});

test("digest cost uses currency formatting in both formats", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-digest-money-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  const last = new Date(); last.setDate(last.getDate() - (last.getDay() || 7));
  ledger.insert([{ source: "codex", at: last.toISOString(), knownCost: 0.001234 }]);
  ledger.close();
  const db = query.open(dir);
  try {
    for (const html of [false, true]) assert.match(weeklyDigest(db, { html }), /Priced cost at API rates \(USD\): \$0\.0012/);
  } finally { db.close(); }
});

test("CLI uses the local ISO week-year and preserves the same week's file", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-digest-week-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.close();
  const clock = join(dir, "clock.cjs");
  require("node:fs").writeFileSync(clock, 'const RealDate = Date; global.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [process.env.TEST_NOW])); } };');
  const run = now => spawnSync(process.execPath, ["--require", clock, join(__dirname, "../cli/usage-harbor.cjs"), "digest", "--week"], {
    cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, NODE_NO_WARNINGS: "1", TZ: "UTC", TEST_NOW: now },
  });
  const first = run("2021-01-01T12:00:00Z");
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /usage-harbor-weekly-digest-2020-W52\.md/);
  const file = join(dir, "usage-harbor-weekly-digest-2020-W52.md");
  const contents = readFileSync(file, "utf8");
  assert.equal(run("2021-01-03T12:00:00Z").status, 1);
  assert.equal(readFileSync(file, "utf8"), contents);
  const next = run("2021-01-04T12:00:00Z");
  assert.equal(next.status, 0, next.stderr);
  assert.match(next.stdout, /usage-harbor-weekly-digest-2020-W53\.md/);
});

test("Wednesday digest names and covers the previous ISO week", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-last-week-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.insert([
    { source: "codex", at: new Date(2026, 2, 1, 12).toISOString(), input: 1000 },
    { source: "codex", at: new Date(2026, 2, 2, 12).toISOString(), input: 1 },
    { source: "codex", at: new Date(2026, 2, 8, 12).toISOString(), input: 10 },
    { source: "codex", at: new Date(2026, 2, 9, 12).toISOString(), input: 10000 },
  ]);
  ledger.close();
  const db = query.open(dir);
  try {
    const now = new Date(2026, 2, 11, 12);
    assert.equal(weeklyDigestFilename(now), "usage-harbor-weekly-digest-2026-W10.md");
    assert.match(weeklyDigest(db, { now }), /2026-03-02 to 2026-03-08/);
    assert.match(weeklyDigest(db, { now }), /Input tokens: 11\n/);
  } finally { db.close(); }
});
