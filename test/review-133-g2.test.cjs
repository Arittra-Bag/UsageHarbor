'use strict';

// Regression tests for the importer and project findings of the release review. Every fixture is synthetic.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { importCodex } = require('../desktop/importers/codex.cjs');
const { importClaude } = require('../desktop/importers/claude.cjs');
const { importCrush } = require('../desktop/importers/crush.cjs');
const { importKiloCli } = require('../desktop/importers/kilo-cli.cjs');
const { project, sessionProject, importFiles, newSummary } = require('../desktop/importers/jsonl.cjs');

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

test('a file that fails to read marks the source, so project repair stays pending', async (t) => {
  const dir = tempDir(t);
  const summary = newSummary('fixture', 'Fixture', [dir]);
  const source = { id: 'fixture', keyPrefix: 'fixture', wants: () => true, newCtx: () => ({}), onLine() {} };
  // A folder passes stat but cannot be read as a file.
  await importFiles({ source, files: [dir], state: {}, commit() {}, summary });
  assert.equal(summary.skipped, 1);
  assert.ok(summary.error);
});

test('an older Crush snapshot at the same time keeps the saved cost baseline', async (t) => {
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
  for (const [cost, time] of [[10, 1796000100], [8, 1796000100], [12, 1796000200]]) {
    setCost(cost, time);
    const { rows } = await collect(importCrush, { home, state });
    costs.push(rows.reduce((sum, row) => sum + row.knownCost, 0));
  }
  assert.deepEqual(costs, [10, 0, 2]);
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
