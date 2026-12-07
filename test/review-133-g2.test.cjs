'use strict';

// Regression tests for the importer and project findings of the release review. Every fixture is synthetic.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { openLedger } = require('../desktop/ledger.cjs');
const { importCodex } = require('../desktop/importers/codex.cjs');
const { importClaude } = require('../desktop/importers/claude.cjs');
const { importCrush } = require('../desktop/importers/crush.cjs');
const { importKiloCli } = require('../desktop/importers/kilo-cli.cjs');
const { project, sessionProject } = require('../desktop/importers/jsonl.cjs');

function tempDir(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'uh-r133-g2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const text = (lines) => lines.map((line) => JSON.stringify(line) + '\n').join('');
function write(file, lines) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, text(lines));
}

async function collect(importer, options) {
  const rows = [];
  const state = options.state ?? {};
  const summary = await importer({ env: {}, platform: 'darwin', onProgress() {}, ...options, state,
    commit: async (batch) => { rows.push(...batch.rows); Object.assign(state, batch.states); } });
  return { rows, state, summary };
}

test('a folder named wt or worktrees under a generic home folder holds ordinary repositories', () => {
  assert.equal(project('/home/alice/repos/wt/service'), 'service');
  assert.equal(project('/home/alice/projects/worktrees/Shop'), 'Shop');
  assert.equal(project('C:\\Users\\alice\\projects\\worktrees\\Shop'), 'Shop');
  // A repository's own worktree folders still roll up.
  assert.equal(project('/home/alice/repos/Shop/wt/feature'), 'Shop');
  assert.equal(project('/home/alice/projects/Shop/worktrees/feature'), 'Shop');
});

test('a Windows drive letter in another case still anchors the session root', () => {
  assert.equal(sessionProject('c:\\Users\\Alice\\Shop\\src', 'C:\\Users\\Alice\\Shop'), 'Shop');
  assert.equal(sessionProject('/Users/alice/shop/src', '/Users/alice/Shop'), 'src');
});

const at = (minute) => `2026-12-01T09:${String(minute).padStart(2, '0')}:00.000Z`;
const totals = (total) => ({ input_tokens: total, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: total });
const count = (minute, total) => ({ timestamp: at(minute), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: totals(total) } } });
const meta = (id, cwd) => ({ timestamp: at(0), type: 'session_meta', payload: { id, cwd, model_provider: 'openai' } });
const turn = (minute, cwd) => ({ timestamp: at(minute), type: 'turn_context', payload: { cwd, model: 'fixture-gpt' } });

test('a forked rollout keeps the call ids 2.2 stored and names its own session', async (t) => {
  const home = tempDir(t);
  write(join(home, '.codex', 'sessions', 'rollout-fork.jsonl'), [
    meta('fixture-child', '/work/Shop'), meta('fixture-parent', '/work/Shop'), count(1, 100), turn(2, '/work/Shop'), count(3, 120),
  ]);
  const { rows } = await collect(importCodex, { home, copied: {} });
  assert.deepEqual(rows.map((row) => [row.extId, row.session, row.input]), [['codex:fixture-parent:120', 'fixture-child', 20]]);
});

test('upgrade replay of a forked rollout repairs projects without adding usage', async (t) => {
  const home = tempDir(t);
  write(join(home, '.codex', 'sessions', 'rollout-fork.jsonl'), [
    meta('fixture-child', '/work/Shop'), meta('fixture-parent', '/work/Shop'), count(1, 100), turn(2, '/work/Shop'), count(3, 120), count(4, 150),
  ]);
  const { rows, state } = await collect(importCodex, { home, copied: {} });
  assert.deepEqual(rows.map((row) => row.extId), ['codex:fixture-parent:120', 'codex:fixture-parent:150']);
  // As 2.2 stored them: the fork's call under the parent session and a stale project, and a distinct parent call
  // whose running total equals the fork's next one, so it holds the same fallback id.
  const file = join(home, 'ledger.sqlite');
  const old = openLedger(file);
  old.commitImport({ rows: [
    { ...rows[0], session: 'fixture-parent', project: 'fork-wt', knownCost: 0.2 },
    { ...rows[1], session: 'fixture-parent', project: 'Parent', input: 50, knownCost: 0.5 },
  ], states: { 'codex:/synthetic/old-fork.jsonl': { offset: 1, ctx: { cwd: '/work/Shop/.codex/worktrees/fork' } } } });
  old.close();
  // Opening without the repair flag runs the one upgrade migration, which leaves project repair pending.
  const raw = new DatabaseSync(file);
  raw.prepare("DELETE FROM saved WHERE name = 'worktree-project-v2'").run();
  raw.close();
  const read = () => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return {
        calls: db.prepare('SELECT ext_id, project, session, input, cost FROM calls ORDER BY ext_id').all().map((row) => ({ ...row })),
        totals: { ...db.prepare('SELECT count(*) AS calls, sum(input) AS input, sum(cost) AS cost FROM calls').get() },
        rollup: { ...db.prepare('SELECT sum(calls) AS calls, sum(input) AS input, sum(cost) AS cost FROM rollup').get() },
      };
    } finally { db.close(); }
  };
  const before = read();
  const ledger = openLedger(file);
  const flag = new DatabaseSync(file, { readOnly: true });
  assert.equal(flag.prepare("SELECT value FROM saved WHERE name = 'worktree-project-v2'").get().value, 'pending');
  flag.close();

  assert.equal(ledger.commitImport({ rows, states: state }), 0);
  const after = read();
  assert.deepEqual(after.totals, before.totals);
  assert.deepEqual(after.rollup, before.rollup);
  assert.deepEqual(after.calls, [
    // The fork's call takes the fork's project and keeps the session 2.2 stored, since repair replaces only the project.
    { ext_id: 'codex:fixture-parent:120', project: 'Shop', session: 'fixture-parent', input: 20, cost: 0.2 },
    // The known collision: a distinct parent call with the same id takes the fork's project during the repair.
    { ext_id: 'codex:fixture-parent:150', project: 'Shop', session: 'fixture-parent', input: 50, cost: 0.5 },
  ]);

  // Once repair finishes, a later import fills gaps only and never moves a project.
  ledger.finishProjectRepair();
  assert.equal(ledger.commitImport({ rows: rows.map((row) => ({ ...row, project: 'Elsewhere' })) }), 0);
  ledger.close();
  assert.deepEqual(read(), after);
});

test('a read position saved before 2.3 keeps its session root when the next turn moves into a subfolder', async (t) => {
  const home = tempDir(t);
  const file = join(home, '.codex', 'sessions', 'rollout-old.jsonl');
  write(file, [meta('fixture-old', '/work/Shop'), turn(1, '/work/Shop'), count(2, 100)]);
  const first = await collect(importCodex, { home, copied: {} });
  assert.equal(first.rows[0].project, 'Shop');
  const key = `codex:${file}`;
  delete first.state[key].ctx.rootCwd;
  fs.appendFileSync(file, text([turn(3, '/work/Shop/src'), count(4, 150)]));
  const next = await collect(importCodex, { home, copied: {}, state: first.state });
  assert.deepEqual(next.rows.map((row) => row.project), ['Shop']);
});

test('a full and a resumed read of a session give the same project root', async (t) => {
  const home = tempDir(t);
  const file = join(home, '.claude', 'projects', 'shop', 'session.jsonl');
  const assistant = (id, minute) => ({ type: 'assistant', timestamp: at(minute), sessionId: 's1', cwd: '/work/Shop/src',
    message: { id, model: 'fixture-model', role: 'assistant', usage: { input_tokens: 10, output_tokens: 1 } } });
  write(file, [{ type: 'user', timestamp: at(0), sessionId: 's1', cwd: '/work/Shop', message: { role: 'user', content: 'hi' } }, assistant('m1', 1)]);
  const first = await collect(importClaude, { home });
  fs.appendFileSync(file, text([assistant('m2', 2)]));
  const next = await collect(importClaude, { home, state: first.state });
  assert.deepEqual([...first.rows, ...next.rows].map((row) => row.project), ['Shop', 'Shop']);
});

// Imports one Crush session after each [cost, updated_at] step and returns the cost each import added.
async function crushSteps(t, steps) {
  const home = tempDir(t);
  const dir = join(home, 'work', 'proj');
  fs.mkdirSync(join(dir, '.crush'), { recursive: true });
  const registry = join(home, '.local', 'share', 'crush', 'projects.json');
  fs.mkdirSync(join(registry, '..'), { recursive: true });
  fs.writeFileSync(registry, JSON.stringify({ projects: [{ path: dir, data_dir: '.crush' }] }));
  const file = join(dir, '.crush', 'crush.db');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_session_id TEXT, title TEXT, message_count INTEGER, prompt_tokens INTEGER, completion_tokens INTEGER, cost REAL, updated_at INTEGER, created_at INTEGER);
    CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, parts TEXT, model TEXT, created_at INTEGER, updated_at INTEGER);`);
  db.prepare("INSERT INTO sessions VALUES ('ses-1', NULL, 's', 1, 100, 10, 10, 1796000100, 1796000000)").run();
  db.close();
  const setCost = (cost, time) => {
    const writer = new DatabaseSync(file);
    writer.prepare('UPDATE sessions SET cost = ?, updated_at = ?').run(cost, time);
    writer.close();
  };
  const state = {};
  const costs = [];
  for (const [cost, time] of steps) {
    setCost(cost, time);
    const { rows } = await collect(importCrush, { home, state });
    costs.push(rows.reduce((sum, row) => sum + row.knownCost, 0));
  }
  return costs;
}

test('an older Crush snapshot at the same time keeps the saved cost baseline', async (t) => {
  assert.deepEqual(await crushSteps(t, [[10, 1796000100], [8, 1796000100], [12, 1796000200]]), [10, 0, 2]);
});

test('a Crush snapshot older than a later read of the same cost keeps the baseline', async (t) => {
  // $10 at 10:00, $10 again at 10:20, a stale $8 copy from 10:10, then $11. The total is $11, not $13.
  const at = 1796000000;
  assert.deepEqual(await crushSteps(t, [[10, at], [10, at + 1200], [8, at + 600], [11, at + 1800]]), [10, 0, 0, 1]);
});

function kiloDb(home, sessionSql) {
  const dir = join(home, '.local', 'share', 'kilo');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'kilo.db'));
  db.exec(`CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL); ${sessionSql}`);
  const blob = JSON.stringify({ role: 'assistant', providerID: 'anthropic', modelID: 'fixture-model', cost: 0.1, path: { cwd: '/work/kilo' },
    time: { created: 1796000010000, completed: 1796000011000 }, tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } } });
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run('m_copy', 'ses_fork', 1796000010000, 1796000051000, blob);
  db.close();
}

test('Kilo CLI stops without moving its cursor when the session lookup fails', async (t) => {
  const home = tempDir(t);
  kiloDb(home, 'CREATE VIEW session AS SELECT id, time_created FROM fixture_missing;');
  const { rows, state, summary } = await collect(importKiloCli, { home });
  assert.equal(rows.length, 0);
  assert.deepEqual(state, {});
  assert.ok(summary.error);
});

test('Kilo CLI without a session table keeps every message', async (t) => {
  const home = tempDir(t);
  kiloDb(home, '');
  const { rows, summary } = await collect(importKiloCli, { home });
  assert.deepEqual(rows.map((row) => row.extId), ['kilo-cli:m_copy']);
  assert.equal(summary.error, null);
});
