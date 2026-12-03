'use strict';
// Fixture schema copied from CodeBurn (https://github.com/getagentseal/codeburn), MIT License, Copyright (c) 2026 AgentSeal.

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { importDevin } = require('../desktop/importers/devin.cjs');

function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'uh-devin-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

async function run(home, state = {}, env = {}, platform = 'darwin') {
  const rows = [];
  const states = { ...state };
  const summary = await importDevin({ home, env, platform, state, commit: async (batch) => {
    rows.push(...batch.rows);
    Object.assign(states, batch.states);
  } });
  return { rows, states, summary };
}

function store(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'sessions.db'));
  db.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, working_directory TEXT NOT NULL, backend_type TEXT, model TEXT NOT NULL,
      agent_mode TEXT, created_at INTEGER NOT NULL, last_activity_at INTEGER NOT NULL, title TEXT,
      main_chain_id INTEGER, hidden INTEGER NOT NULL DEFAULT 0, metadata TEXT
    );
    CREATE TABLE message_nodes (
      row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, node_id INTEGER NOT NULL,
      parent_node_id INTEGER, chat_message TEXT NOT NULL, created_at INTEGER NOT NULL, metadata TEXT,
      UNIQUE(session_id, node_id)
    );
  `);
  db.prepare('INSERT INTO sessions (id, working_directory, model, created_at, last_activity_at) VALUES (?, ?, ?, ?, ?)')
    .run('alpha', '/fixture/work/devin-app', 'adaptive', 1_800_000_000, 1_800_000_100);
  return db;
}

const add = (db, node, message) => db.prepare('INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?)')
  .run('alpha', node, node > 1 ? node - 1 : null, typeof message === 'string' ? message : JSON.stringify(message), 1_800_000_000);
const assistant = (request, metrics, extra = {}) => ({
  role: 'assistant', content: 'fixture', tool_calls: [{ name: 'exec' }],
  metadata: { request_id: request, generation_model: 'fixture-model', created_at: '2026-11-30T10:01:00Z', metrics, ...extra },
});
const r1 = { input_tokens: 100, output_tokens: 20, cache_read_tokens: 400, cache_creation_tokens: null, total_time_ms: 1500 };

test('devin-cli reads one row per request and adds nothing on a second run', async (t) => {
  const home = tempHome(t);
  const db = store(join(home, '.local', 'share', 'devin', 'cli'));
  add(db, 1, { role: 'system', content: 'fixture' });
  add(db, 2, { role: 'user', content: 'fixture', metadata: { is_user_input: true } });
  add(db, 3, assistant('r1', r1));
  // A sibling retry of the same request counts once.
  add(db, 4, assistant('r1', r1));
  add(db, 5, 'not json');
  add(db, 6, assistant(undefined, { input_tokens: 7, output_tokens: 3, cache_read_tokens: 0, cache_creation_tokens: 50 }, { generation_model: undefined, created_at: undefined }));
  add(db, 7, assistant('r-empty', { input_tokens: 0, output_tokens: 0 }));
  add(db, 8, { role: 'assistant', content: 'no metadata' });

  const first = await run(home);
  assert.equal(first.summary.found, true);
  assert.equal(first.summary.error, null);
  assert.deepEqual(first.rows.map((row) => [row.extId, row.model, row.input, row.cached, row.cacheWrite, row.output, row.milliseconds, row.at]), [
    // input is the whole prompt, so cache reads and writes are added to the fresh input_tokens.
    ['devin-cli:alpha:r1', 'fixture-model', 500, 400, 0, 20, 1500, '2026-11-30T10:01:00.000Z'],
    // No model on the node and "adaptive" on the session leaves the model unknown. The time falls back to the row's seconds.
    ['devin-cli:alpha:row:6', null, 57, 0, 50, 3, null, new Date(1_800_000_000_000).toISOString()],
  ]);
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, first.rows.length);
  assert.deepEqual({ ...first.rows[0], extId: null, at: null }, {
    source: 'devin-cli', extId: null, at: null, provider: 'devin', model: 'fixture-model', client: 'Devin CLI', project: 'devin-app', branch: null,
    session: 'alpha', endpoint: 'devin', status: 200, milliseconds: 1500, input: 500, cached: 400, cacheWrite: 0, cacheWrite1h: 0,
    output: 20, reasoning: null, speed: null, geo: null, keyHint: null, knownCost: null, agent: null, via: 'cli', seat: null, account: null,
  });

  const second = await run(home, first.states);
  assert.equal(second.rows.length, 0);

  add(db, 9, assistant('r2', r1));
  db.close();
  const third = await run(home, first.states);
  assert.deepEqual(third.rows.map((row) => row.extId), ['devin-cli:alpha:r2']);
});

test('devin-cli honours XDG_DATA_HOME and tolerates a store without message_nodes', async (t) => {
  const home = tempHome(t);
  const db = store(join(home, 'xdg', 'devin', 'cli'));
  add(db, 1, assistant('r1', r1));
  db.close();
  const { rows } = await run(home, {}, { XDG_DATA_HOME: join(home, 'xdg') });
  assert.deepEqual(rows.map((row) => row.extId), ['devin-cli:alpha:r1']);

  const old = tempHome(t);
  fs.mkdirSync(join(old, '.local', 'share', 'devin', 'cli'), { recursive: true });
  const legacy = new DatabaseSync(join(old, '.local', 'share', 'devin', 'cli', 'sessions.db'));
  legacy.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY)');
  legacy.close();
  const empty = await run(old);
  assert.equal(empty.summary.found, true);
  assert.equal(empty.summary.error, null);
  assert.equal(empty.rows.length, 0);
});

test('devin-cli reads %APPDATA%\\devin\\cli on Windows and still reads ~/.local/share there', async (t) => {
  const home = tempHome(t);
  const db = store(join(home, 'Roaming', 'devin', 'cli'));
  add(db, 1, assistant('r1', r1));
  db.close();
  const old = store(join(home, '.local', 'share', 'devin', 'cli'));
  add(old, 1, assistant('r2', r1));
  old.close();
  const { rows, summary } = await run(home, {}, { APPDATA: join(home, 'Roaming') }, 'win32');
  assert.equal(summary.found, true);
  assert.deepEqual(rows.map((row) => row.extId).sort(), ['devin-cli:alpha:r1', 'devin-cli:alpha:r2']);
});

test('devin-cli does not take a Fusion profile on the session for a model', async (t) => {
  const home = tempHome(t);
  const db = store(join(home, '.local', 'share', 'devin', 'cli'));
  db.prepare('UPDATE sessions SET model = ?').run('fusion-fixture-medium-sidekick-fixture-2-medium');
  add(db, 1, assistant('r1', r1, { generation_model: undefined }));
  db.close();
  assert.deepEqual((await run(home)).rows.map((row) => row.model), [null]);
});
