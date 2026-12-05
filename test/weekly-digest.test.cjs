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
  for (const html of [false, true]) {
    const text = weeklyDigest(db, { now, html });
    assert.match(text, /Input tokens: 100/);
    assert.match(text, /Priced cost at API rates \(USD\): 2/);
    assert.doesNotMatch(text, /private|example|999|\$8/);
    if (html) assert.match(text, /<!doctype html>/);
  }
  db.close();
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
