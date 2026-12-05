"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { copyFileSync, mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { openLedger } = require("../desktop/ledger.cjs");
const { project } = require("../desktop/importers/jsonl.cjs");

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-v220-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "ledger.sqlite");
  copyFileSync(join(__dirname, "fixtures", "ledger-v2.2.0.sqlite"), file);
  return file;
}

function snapshot(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const all = sql => db.prepare(sql).all().map(row => ({ ...row }));
    return {
      totals: all("SELECT source, substr(at, 1, 10) AS day, model, sum(input) AS input, sum(cached) AS cached, sum(output) AS output, sum(cost) AS cost FROM calls GROUP BY source, day, model ORDER BY source, day, model"),
      rollup: all("SELECT source, substr(at, 1, 10) AS day, model, sum(input) AS input, sum(cached) AS cached, sum(output) AS output, sum(cost) AS cost FROM rollup GROUP BY source, day, model ORDER BY source, day, model"),
      projects: all("SELECT ext_id, project FROM calls ORDER BY ext_id"),
      states: all("SELECT * FROM states ORDER BY key"),
      flags: all("SELECT * FROM saved WHERE name LIKE 'worktree-project-%' ORDER BY name"),
    };
  } finally { db.close(); }
}

const row = (extId, source, at, model, cwd, session, cost) => ({ extId, source, at, model, project: project(cwd), session,
  provider: "example", client: source, endpoint: source, status: 200, input: 1000, cached: 100, output: 200, knownCost: cost });
const reread = [
  row("fixture-1", "claude-code", "2026-12-01T10:00:00.000Z", "model-a", "/synthetic/sample-repo/.claude/worktrees/feature-a", "session-1", 1),
  row("fixture-3", "codex", "2026-12-02T11:00:00.000Z", "model-a", "/synthetic/sample-repo/.codex/worktrees/feature-b", "session-3", 3),
];

test("2.2 ledger preserves totals and repairs worktree projects once", t => {
  const file = fixture(t);
  const raw = new DatabaseSync(file);
  raw.prepare("INSERT INTO saved (name, value) VALUES ('worktree-project-v1', 'done')").run();
  raw.close();
  const before = snapshot(file);
  assert.deepEqual(before.flags, [{ name: "worktree-project-v1", value: "done" }]);
  const ledger = openLedger(file);
  assert.equal(ledger.getStates()["claude:/synthetic/sample-repo/.claude/worktrees/feature-a/session-1.jsonl"], undefined);
  ledger.commitImport({ rows: reread });
  ledger.finishProjectRepair();
  ledger.close();
  const after = snapshot(file);
  assert.deepEqual(after.totals, before.totals);
  assert.deepEqual(after.rollup, before.rollup);
  assert.deepEqual(after.projects.map(item => item.project), ["sample-repo", "sample-repo", "sample-repo"]);
  assert.deepEqual(after.flags, [{ name: "worktree-project-v2", value: "done" }]);
  openLedger(file).close();
  assert.deepEqual(snapshot(file), after);
});

test("interrupted worktree migration rolls back and retries on next open", t => {
  const file = fixture(t);
  const before = snapshot(file);
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function (sql, ...args) {
    if (sql.startsWith("SELECT DISTINCT session FROM calls")) throw new Error("synthetic interruption");
    return prepare.call(this, sql, ...args);
  };
  try {
    assert.throws(() => openLedger(file), /synthetic interruption/);
  } finally {
    DatabaseSync.prototype.prepare = prepare;
  }
  assert.deepEqual(snapshot(file), before);
  const ledger = openLedger(file);
  ledger.commitImport({ rows: reread });
  ledger.finishProjectRepair();
  ledger.close();
  assert.deepEqual(snapshot(file).totals, before.totals);
  assert.deepEqual(snapshot(file).projects.map(item => item.project), ["sample-repo", "sample-repo", "sample-repo"]);
});
