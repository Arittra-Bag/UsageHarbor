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
  const dir = mkdtempSync(join(tmpdir(), "harbor-query-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.insert([{ source: "codex", at: "2026-12-01T00:15:00.000Z", project: "/synthetic/work/project", session: "session-a", model: "model-a", input: 100, cached: 20, output: 10, knownCost: 2 }]);
  const now = new Date();
  const reset = new Date(now.getTime() + 3600000).toISOString();
  ledger.upsertSeat({ seat: "sample-seat", source: "codex", label: "Work" });
  ledger.setLimit("codex", { at: now.toISOString(), seat: "sample-seat", windows: [{ name: "5 hour", windowMinutes: 300, usedPercent: 50, resetsAt: reset }] });
  ledger.upsertSeat({ seat: "second-seat", source: "codex", label: "Other" });
  ledger.setLimit("codex", { at: now.toISOString(), seat: "second-seat", isDefault: false, windows: [{ name: "5 hour", windowMinutes: 300, usedPercent: 25, resetsAt: reset }] });
  const expected = ledger.limits(now).codex;
  ledger.close();
  return { dir, now, expected };
}
const cli = join(__dirname, "../cli/usage-harbor.cjs");
function run(dir, args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, TZ: "America/Los_Angeles", NODE_NO_WARNINGS: "1" } });
}
test("queries return local dates and read-only usage reports", t => {
  const { dir } = fixture(t);
  const db = query.open(dir);
  t.after(() => db.close());
  assert.throws(() => db.exec("DELETE FROM calls"), /readonly/i);
  const day = new Date("2026-12-01T00:15:00Z");
  const local = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  assert.deepEqual(query.daily(db, { since: local, until: local })[0], { day: local, tool: "codex", model: "model-a", input: 100, cached: 20, output: 10, cost: 2 });
  assert.equal(query.monthly(db, {})[0].tokens, 110);
  assert.equal(query.sessions(db, {})[0].project, "project");
  assert.deepEqual(query.daily(db, { tool: "claude-code" }), []);
});
test("limits match the Overview window and seat", t => {
  const { dir, now, expected } = fixture(t);
  const db = query.open(dir);
  t.after(() => db.close());
  const row = query.limits(db, { now }).find(item => item.account === "Work");
  assert.deepEqual([row.account, row.usedPercent, row.resetsAt, row.source, row.readAt, row.runOutAt],
    ["Work", expected.usedPercent, expected.resetsAt, expected.origin, expected.observedAt, expected.runOutAt]);
  assert.equal(row.ageMs, 0);
  assert.deepEqual(query.limits(db, { now }).map(item => item.account).sort(), ["Other", "Work"]);
  assert.deepEqual(query.limits(db, { now: new Date(now.getTime() + 7200000) }), []);
});
test("CLI JSON commands, date filters and argument errors", t => {
  const { dir } = fixture(t);
  for (const cmd of ["daily", "monthly", "session", "limits"]) {
    const result = run(dir, [cmd, "--json"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).length, cmd === "limits" ? 2 : 1);
  }
  const daily = run(dir, ["daily", "--json", "--since", "2026-11-30", "--until", "2026-11-30"]);
  assert.equal(JSON.parse(daily.stdout)[0].day, "2026-11-30");
  for (const args of [["bad"], ["daily", "--since", "2026-02-30"], ["daily", "--tool", "bad"], ["daily", "--json", "--json"], ["daily", "--until"]]) assert.equal(run(dir, args).status, 2);
  assert.match(run(dir, ["daily"]).stdout, /model-a/);
  assert.equal(run(join(dir, "missing"), ["daily"]).status, 1);
});
