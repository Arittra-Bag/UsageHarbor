'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { importCrush } = require('../desktop/importers/crush.cjs');

function tempHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), 'uh-crush-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

// Columns as in charmbracelet/crush internal/db/migrations, trimmed to the ones read.
function projectDb(home, registry, name) {
  const dir = join(home, 'work', name);
  fs.mkdirSync(join(dir, '.crush'), { recursive: true });
  fs.mkdirSync(join(registry, '..'), { recursive: true });
  fs.writeFileSync(registry, JSON.stringify({ projects: [{ path: dir, data_dir: '.crush', last_accessed: '2026-11-30T10:00:00Z' }] }));
  const db = new DatabaseSync(join(dir, '.crush', 'crush.db'));
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_session_id TEXT, title TEXT NOT NULL, message_count INTEGER NOT NULL DEFAULT 0,
      prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0.0,
      updated_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL, parts TEXT NOT NULL DEFAULT '[]',
      model TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);`);
  const session = db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  session.run('ses-root', null, 'root', 3, 9000, 300, 0.42, 1796000100, 1796000000);
  session.run('ses-child', 'ses-root', 'child', 1, 500, 50, 0.05, 1796000050, 1796000010);
  session.run('ses-free', null, 'free', 1, 10, 10, 0, 1796000200, 1796000150);
  const message = db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)');
  message.run('m1', 'ses-root', 'assistant', '[]', 'fixture-a', 1796000001, 1796000001);
  message.run('m2', 'ses-root', 'assistant', '[]', 'fixture-b', 1796000002, 1796000002);
  message.run('m3', 'ses-root', 'assistant', '[]', 'fixture-b', 1796000003, 1796000003);
  message.run('m4', 'ses-root', 'user', '[]', null, 1796000004, 1796000004);
  db.close();
  return join(dir, '.crush', 'crush.db');
}

async function run(home, options = {}, state = {}) {
  const rows = [];
  const states = {};
  const summary = await importCrush({
    home, env: {}, platform: 'darwin', state, onProgress() {}, ...options,
    commit({ rows: batch, states: saved }) {
      rows.push(...batch);
      Object.assign(states, saved);
    },
  });
  return { rows, state: { ...state, ...states }, summary };
}

test('Crush reads registered project databases, root sessions with a cost only, and resumes', async (t) => {
  const home = tempHome(t);
  const file = projectDb(home, join(home, '.local', 'share', 'crush', 'projects.json'), 'app');
  const first = await run(home);
  assert.equal(first.summary.found, true);
  assert.equal(first.rows.length, 1);
  assert.deepEqual({ ...first.rows[0] }, {
    source: 'crush', extId: 'crush:ses-root:0', at: new Date(1796000100000).toISOString(), provider: null, model: 'fixture-b',
    client: 'Crush', project: 'app', branch: null, session: 'ses-root', endpoint: 'crush', status: 200, milliseconds: null,
    input: null, cached: null, cacheWrite: null, cacheWrite1h: null, output: null, reasoning: null, speed: null, geo: null,
    keyHint: null, knownCost: 0.42, agent: null, via: 'cli', seat: null, granularity: 'session', account: null,
  });
  assert.deepEqual(first.state[`crush:${file}`], { sessions: { 'ses-root': [1796000100, 420000] } });

  const quiet = await run(home, {}, first.state);
  assert.equal(quiet.rows.length, 0);

  // A session that keeps going adds one row holding only its growth, at its last update.
  const writer = new DatabaseSync(file);
  writer.prepare('UPDATE sessions SET cost = 0.9, updated_at = 1796000900 WHERE id = ?').run('ses-root');
  writer.close();
  const later = await run(home, {}, quiet.state);
  assert.deepEqual(later.rows.map((row) => [row.extId, row.knownCost, row.at, row.granularity]),
    [['crush:ses-root:420000', 0.48, new Date(1796000900000).toISOString(), 'session']]);
  assert.equal((await run(home, {}, later.state)).rows.length, 0);
});

test('Crush finds its registry under LOCALAPPDATA on Windows and in an added project folder', async (t) => {
  const home = tempHome(t);
  const local = join(home, 'AppData', 'Local');
  projectDb(home, join(local, 'crush', 'projects.json'), 'win-app');
  const win = await run(home, { platform: 'win32', env: { LOCALAPPDATA: local } });
  assert.deepEqual(win.rows.map((row) => [row.extId, row.project]), [['crush:ses-root:0', 'win-app']]);

  const other = tempHome(t);
  projectDb(other, join(other, 'unused', 'projects.json'), 'extra-app');
  const added = await run(home, { extra: [{ source: 'crush', path: join(other, 'work', 'extra-app'), label: 'Work' }] });
  assert.deepEqual(added.rows.map((row) => [row.extId, row.project, row.account]), [['crush:ses-root:0', 'extra-app', 'Work']]);
});

test('Crush never counts a session twice after its read position is forgotten', async (t) => {
  const home = tempHome(t);
  const file = projectDb(home, join(home, '.local', 'share', 'crush', 'projects.json'), 'app');
  const first = await run(home);
  // The database was missing for one full read, so its state is gone when it comes back grown.
  const writer = new DatabaseSync(file);
  const update = writer.prepare('UPDATE sessions SET cost = ?, updated_at = ? WHERE id = ?');
  update.run(0.9, 1796000900, 'ses-root');
  const back = await run(home);
  // The ledger keeps the first row of an id, so the same id again adds nothing.
  assert.deepEqual(back.rows.map((row) => row.extId), first.rows.map((row) => row.extId));
  update.run(1.2, 1796001200, 'ses-root');
  writer.close();
  const grown = await run(home, {}, back.state);
  assert.deepEqual(grown.rows.map((row) => row.knownCost), [0.3]);
  assert.equal(first.rows.some((row) => row.extId === grown.rows[0].extId), false);
});
