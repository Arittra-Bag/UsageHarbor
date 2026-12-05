"use strict";
process.env.TZ = "UTC";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { openLedger } = require("../desktop/ledger.cjs");
const query = require("../desktop/query.cjs");
const max = Number.MAX_SAFE_INTEGER;

function fixture(t, rows) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-overflow-"));
  let ledger;
  let writer;
  let db;
  t.after(() => {
    if (db) db.close();
    if (writer) writer.close();
    if (ledger) ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.close();
  ledger = null;
  writer = new DatabaseSync(join(dir, "usage.sqlite"));
  const insert = writer.prepare(`INSERT INTO calls (source, at, endpoint, status, model, session, input, cached, cache_write, cache_write_1h, output, reasoning, cost)
    VALUES ('codex', ?, 'codex', 200, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const row of rows) insert.run(row.at ?? "2026-05-01T12:00:00.000Z", row.model ?? "fixture", row.session ?? "session",
    row.input ?? null, row.cached ?? null, row.cacheWrite ?? null, row.cacheWrite1h ?? null, row.output ?? null, row.reasoning ?? null, row.cost ?? null);
  writer.close();
  writer = null;
  db = query.open(dir);
  return { db, dir };
}
function cli(dir, command) {
  return spawnSync(process.execPath, [join(__dirname, "../cli/usage-harbor.cjs"), command, "--json"], {
    encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, TZ: "UTC", NODE_NO_WARNINGS: "1" },
  });
}
test("daily rejects unsafe totals for every token component", t => {
  for (const field of ["input", "cached", "output", "cacheWrite", "cacheWrite1h", "reasoning"]) {
    const { db } = fixture(t, [{ [field]: max }, { [field]: 1 }, { [field]: 1 }]);
    assert.throws(() => query.daily(db), /safe integer range/);
  }
});
test("invalid source counts fail at the boundary for each report", t => {
  const { db } = fixture(t, [{ input: 1.5 }]);
  for (const report of [query.daily, query.monthly, query.sessions]) assert.throws(() => report(db), /safe integer range/);
});
test("monthly rejects input plus output and cross-day component overflow", t => {
  const first = fixture(t, [{ input: max, output: 1 }]);
  assert.throws(() => query.monthly(first.db), /safe integer range/);
  const second = fixture(t, [{ at: "2026-05-01T12:00:00.000Z", cacheWrite: max }, { at: "2026-05-02T12:00:00.000Z", cacheWrite: 1 }]);
  assert.equal(query.daily(second.db).length, 2);
  assert.throws(() => query.monthly(second.db), /safe integer range/);
  const third = fixture(t, [{ at: "2026-05-01T12:00:00.000Z", input: max }, { at: "2026-05-02T12:00:00.000Z", output: 1 }]);
  assert.throws(() => query.monthly(third.db), /safe integer range/);
  const separate = fixture(t, [{ at: "2026-05-01T12:00:00.000Z", input: max }, { at: "2026-06-01T12:00:00.000Z", input: 1 }]);
  assert.deepEqual(query.monthly(separate.db).map(row => row.tokens), [max, 1]);
});
test("cost overflow fails daily, monthly and session reports", t => {
  const same = fixture(t, [{ cost: 1e308 }, { cost: 1e308 }]);
  assert.throws(() => query.daily(same.db), /Cost total is not finite/);
  assert.throws(() => query.sessions(same.db), /Cost total is not finite/);
  const days = fixture(t, [{ at: "2026-05-01T12:00:00.000Z", cost: 1e308 }, { at: "2026-05-02T12:00:00.000Z", cost: 1e308 }]);
  assert.equal(query.daily(days.db).length, 2);
  assert.throws(() => query.monthly(days.db), /Cost total is not finite/);
  const source = fixture(t, [{ cost: Infinity }]);
  for (const report of [query.daily, query.monthly, query.sessions]) assert.throws(() => report(source.db), /Cost is not finite/);
});
test("large safe totals remain exact, and CLI fails without JSON on overflow", t => {
  const safe = fixture(t, [{ input: max - 1, output: 1, cost: 1e307 }]);
  assert.equal(query.monthly(safe.db)[0].tokens, max);
  assert.equal(query.daily(safe.db)[0].cost, 1e307);
  const unsafe = fixture(t, [{ input: max }, { input: 1 }]);
  const result = cli(unsafe.dir, "daily");
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /safe integer range/);
  const cost = fixture(t, [{ cost: 1e308 }, { cost: 1e308 }]);
  for (const command of ["daily", "monthly", "session"]) {
    const output = cli(cost.dir, command);
    assert.equal(output.status, 1);
    assert.equal(output.stdout, "");
    assert.match(output.stderr, /Cost total is not finite/);
  }
});
