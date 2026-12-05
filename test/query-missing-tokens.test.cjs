"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { openLedger } = require("../desktop/ledger.cjs");
const query = require("../desktop/query.cjs");

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-tokens-"));
  let ledger;
  let db;
  t.after(() => {
    if (db) db.close();
    if (ledger) ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.insert([
    { source: "codebuff", at: "2026-05-01T12:00:00Z", model: "a-zero", input: 0, cached: 0, output: 0, knownCost: 0 },
    { source: "codebuff", at: "2026-05-01T12:01:00Z", model: "b-missing", knownCost: 2 },
    { source: "codebuff", at: "2026-05-01T12:02:00Z", model: "c-mixed", input: 10, cached: 2, output: 5, knownCost: 3 },
    { source: "codebuff", at: "2026-05-01T12:03:00Z", model: "c-mixed", input: null, cached: 0, output: 0, knownCost: 1 },
    { source: "codebuff", at: "2026-05-02T12:00:00Z", model: "b-missing", input: 4, cached: null, output: null, knownCost: 4 },
    { source: "claude-code", at: "2026-05-01T12:00:00Z", model: "other", input: 0, cached: 0, output: 0, knownCost: 0 },
  ]);
  ledger.close();
  ledger = null;
  db = query.open(dir);
  return { dir, db };
}
function cli(dir, ...args) {
  return spawnSync(process.execPath, [join(__dirname, "../cli/usage-harbor.cjs"), ...args], {
    encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, TZ: "UTC", NODE_NO_WARNINGS: "1" },
  });
}
test("daily preserves zero and marks missing token fields per group", t => {
  const { db } = fixture(t);
  const rows = query.daily(db, { tool: "codebuff" });
  const zero = rows.find(row => row.model === "a-zero");
  assert.deepEqual([zero.input, zero.cached, zero.output, zero.cost], [0, 0, 0, 0]);
  for (const marker of ["missingInput", "missingCached", "missingOutput"]) assert.equal(Object.hasOwn(zero, marker), false);
  const unknown = rows.find(row => row.model === "b-missing" && row.cost === 2);
  assert.deepEqual([unknown.input, unknown.cached, unknown.output, unknown.missingInput, unknown.missingCached, unknown.missingOutput, unknown.cost], [0, 0, 0, 1, 1, 1, 2]);
  const mixed = rows.find(row => row.model === "c-mixed");
  assert.deepEqual([mixed.input, mixed.cached, mixed.output, mixed.missingInput, mixed.cost], [10, 2, 5, 1, 4]);
  assert.equal(Object.hasOwn(mixed, "missingCached"), false);
  assert.equal(Object.hasOwn(mixed, "missingOutput"), false);
});
test("monthly aggregates missing input and output across days and models", t => {
  const { db } = fixture(t);
  const rows = query.monthly(db, {});
  const mixed = rows.find(row => row.tool === "codebuff");
  assert.deepEqual([mixed.tokens, mixed.missingInput, mixed.missingOutput, mixed.cost], [19, 2, 2, 10]);
  assert.equal(Object.hasOwn(mixed, "missingCached"), false);
  const zero = rows.find(row => row.tool === "claude-code");
  assert.equal(zero.tokens, 0);
  assert.equal(Object.hasOwn(zero, "missingInput"), false);
  assert.equal(Object.hasOwn(zero, "missingOutput"), false);
});
test("CLI exposes markers introduced after the first row in JSON and tables", t => {
  const { dir } = fixture(t);
  for (const command of ["daily", "monthly"]) {
    const json = cli(dir, command, "--json");
    assert.equal(json.status, 0, json.stderr);
    const rows = JSON.parse(json.stdout);
    assert.equal(Object.hasOwn(rows[0], "missingInput"), false);
    assert.ok(rows.some(row => row.missingInput > 0));
    const table = cli(dir, command);
    assert.equal(table.status, 0, table.stderr);
    const [header] = table.stdout.split("\n");
    assert.match(header, /missingInput/);
    assert.match(header, /missingOutput/);
    if (command === "daily") assert.match(header, /missingCached/);
    const line = table.stdout.split("\n").find(value => value.includes(command === "daily" ? "b-missing" : "codebuff"));
    assert.equal(line.slice(header.indexOf("missingInput"), header.indexOf("missingInput") + "missingInput".length).trim(), command === "daily" ? "1" : "2");
  }
});
