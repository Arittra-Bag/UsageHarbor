"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createHash } = require("node:crypto");
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { openLedger } = require("../desktop/ledger.cjs");
const { createImporter } = require("../desktop/importers/index.cjs");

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
      projectRollup: all("SELECT project, sum(calls) AS calls, sum(input) AS input, sum(cached) AS cached, sum(output) AS output, sum(cost) AS cost FROM rollup GROUP BY project ORDER BY project"),
      projects: all("SELECT ext_id, project FROM calls ORDER BY ext_id"),
      states: all("SELECT * FROM states ORDER BY key"),
      flags: all("SELECT * FROM saved WHERE name LIKE 'worktree-project-%' ORDER BY name"),
    };
  } finally { db.close(); }
}

function syntheticLogs(home) {
  const files = {
    claude: join(home, ".claude", "projects", "fixture-worktrees-feature-a", "session-1.jsonl"),
    codex: join(home, ".codex", "sessions", "2026", "12", "02", "session-3.jsonl"),
    unrelated: join(home, ".claude", "projects", "fixture-main", "session-2.jsonl"),
  };
  const claude = (id, cwd, session, at, model) => ({ type: "assistant", timestamp: at, cwd, sessionId: session,
    message: { role: "assistant", id, model, usage: { input_tokens: 900, cache_read_input_tokens: 100, output_tokens: 200 } } });
  const logs = {
    claude: [claude("fixture-1", "/synthetic/sample-repo/.claude/worktrees/feature-a", "session-1", "2026-12-01T10:00:00.000Z", "model-a")],
    codex: [
      { type: "session_meta", payload: { id: "session-3", cwd: "/synthetic/sample-repo/.codex/worktrees/feature-b" } },
      { type: "turn_context", payload: { model: "model-a" } },
      { type: "token_usage_record", timestamp: "2026-12-02T11:00:00.000Z", payload: { response_id: "fixture-3", usage: { input_tokens: 1000, cached_input_tokens: 100, output_tokens: 200 } } },
    ],
    unrelated: [claude("fixture-2", "/synthetic/sample-repo", "session-2", "2026-12-02T10:00:00.000Z", "model-b")],
  };
  for (const [name, file] of Object.entries(files)) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, logs[name].map(line => JSON.stringify(line)).join("\n") + "\n");
  }
  return files;
}

function relocateCheckpoints(file, files) {
  const db = new DatabaseSync(file);
  const move = db.prepare("UPDATE states SET key = ? WHERE key = ?");
  move.run(`claude:${files.claude}`, "claude:/synthetic/sample-repo/.claude/worktrees/feature-a/session-1.jsonl");
  move.run(`codex:${files.codex}`, "codex:/synthetic/sample-repo/.codex/worktrees/feature-b/session-3.jsonl");
  move.run(`claude:${files.unrelated}`, "claude:/synthetic/sample-repo/session-2.jsonl");
  const update = db.prepare("UPDATE states SET value = ? WHERE key = ?");
  for (const [name, key] of [["unrelated", `claude:${files.unrelated}`], ["codex", `codex:${files.codex}`]]) {
    const stat = statSync(files[name]);
    const big = statSync(files[name], { bigint: true });
    const checkpoint = { offset: stat.size, size: stat.size, mtimeMs: stat.mtimeMs, identity: `${big.dev}:${big.ino}`,
      tail: createHash("sha256").update(readFileSync(files[name])).digest("base64") };
    if (name === "codex") checkpoint.ctx = { session: "session-3", cwd: "/synthetic/sample-repo/.codex/worktrees/feature-b",
      rootCwd: "/synthetic/sample-repo/.codex/worktrees/feature-b", model: "model-a", turns: true, mode: "record", meta: true };
    update.run(JSON.stringify(checkpoint), key);
  }
  db.close();
}

async function repair(ledger, home) {
  const { sources } = await createImporter({ home, env: {}, state: ledger.getStates(), commit: batch => ledger.commitImport(batch) }).runOnce();
  for (const id of ["claude-code", "codex"]) {
    const source = sources.find(item => item.id === id);
    assert.equal(source.error, null);
    assert.equal(source.rows, 1);
  }
  ledger.finishProjectRepair();
}

const repairedRollup = [{ project: "sample-repo", calls: 3, input: 3000, cached: 300, output: 600, cost: 6 }];

test("2.2 ledger preserves totals and repairs worktree projects once", async t => {
  const file = fixture(t);
  const home = dirname(file);
  const files = syntheticLogs(home);
  relocateCheckpoints(file, files);
  const raw = new DatabaseSync(file);
  raw.prepare("INSERT INTO saved (name, value) VALUES ('worktree-project-v1', 'done')").run();
  raw.close();
  const before = snapshot(file);
  assert.deepEqual(before.flags, [{ name: "worktree-project-v1", value: "done" }]);
  assert.deepEqual(before.projectRollup.map(item => item.project), ["feature-a", "feature-b", "sample-repo"]);
  const ledger = openLedger(file);
  const states = ledger.getStates();
  assert.equal(states[`claude:${files.claude}`], undefined);
  assert.equal(states[`codex:${files.codex}`], undefined);
  assert.equal(states[`claude:${files.unrelated}`].offset, statSync(files.unrelated).size);
  await repair(ledger, home);
  ledger.close();
  const after = snapshot(file);
  assert.deepEqual(after.totals, before.totals);
  assert.deepEqual(after.rollup, before.rollup);
  assert.deepEqual(after.projectRollup, repairedRollup);
  assert.deepEqual(after.states.find(item => item.key === `claude:${files.unrelated}`),
    before.states.find(item => item.key === `claude:${files.unrelated}`));
  assert.deepEqual(after.projects.map(item => item.project), ["sample-repo", "sample-repo", "sample-repo"]);
  assert.deepEqual(after.flags, [{ name: "worktree-project-v2", value: "done" }]);
  const checkpoint = `claude:${home}/fixture-worktrees-new/session.jsonl`;
  const db = new DatabaseSync(file);
  db.prepare("INSERT INTO states (key, value) VALUES (?, ?)").run(checkpoint, JSON.stringify({ offset: 123 }));
  db.close();
  const reopened = openLedger(file);
  assert.deepEqual(reopened.getStates()[checkpoint], { offset: 123 });
  reopened.close();
  const twice = snapshot(file);
  assert.deepEqual(twice.states.filter(state => state.key !== checkpoint), after.states);
  assert.deepEqual({ ...twice, states: after.states }, after);
});

test("interrupted worktree migration rolls back and retries on next open", async t => {
  const file = fixture(t);
  const home = dirname(file);
  const files = syntheticLogs(home);
  relocateCheckpoints(file, files);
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
  await repair(ledger, home);
  ledger.close();
  assert.deepEqual(snapshot(file).totals, before.totals);
  assert.deepEqual(snapshot(file).projects.map(item => item.project), ["sample-repo", "sample-repo", "sample-repo"]);
  assert.deepEqual(snapshot(file).projectRollup, repairedRollup);
});

test("multi-project session clears its checkpoint and preserves other sessions", t => {
  const file = fixture(t);
  const db = new DatabaseSync(file);
  db.prepare("UPDATE calls SET session = ?").run("shared-session");
  db.prepare("INSERT INTO states (key, value) VALUES (?, ?)").run("claude:/synthetic/shared-session.jsonl", "{}");
  db.prepare("INSERT INTO states (key, value) VALUES (?, ?)").run("claude:/synthetic/other-session.jsonl", "{}");
  db.close();
  const before = snapshot(file);
  assert.equal(new Set(before.projects.map(row => row.project)).size, 3);
  const ledger = openLedger(file);
  assert.equal(ledger.getStates()["claude:/synthetic/shared-session.jsonl"], undefined);
  assert.deepEqual(ledger.getStates()["claude:/synthetic/other-session.jsonl"], {});
  ledger.close();
  const after = snapshot(file);
  assert.deepEqual(after.totals, before.totals);
  assert.deepEqual(after.rollup, before.rollup);
  assert.deepEqual(after.flags, [{ name: "worktree-project-v2", value: "pending" }]);
  const reopened = openLedger(file);
  reopened.close();
  assert.deepEqual(snapshot(file), after);
});
