'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { importMimo } = require('../desktop/importers/mimo.cjs');

// Every fixture below is synthetic.
async function run(home, state, options = {}) {
  const rows = [];
  const summary = await importMimo({
    home, env: {}, platform: process.platform, state, ...options,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { summary, rows };
}

const message = (created, extra = {}) => JSON.stringify({
  role: 'assistant', modelID: 'fixture-mimo', providerID: 'xiaomi', cost: 0.25, path: { cwd: '/fixture/mimo-app' },
  tokens: { input: 100, output: 20, reasoning: 15, cache: { read: 1000, write: 250 } },
  time: { created, completed: created + 2000 }, ...extra,
});

function database(file) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL);
    CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, version TEXT, time_created INTEGER);`);
  return db;
}

test('MiMo Code reads every channel database once, tells desktop from CLI and skips fork copies', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-mimo-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  const dir = join(home, '.local', 'share', 'mimocode');
  const T = 1796000000000;
  const db = database(join(dir, 'mimocode.db'));
  const session = db.prepare('INSERT INTO session VALUES (?, ?, ?, ?)');
  session.run('ses_cli', '/fixture/from-session', '0.4.1', T - 1000);
  session.run('ses_desktop', '/fixture/desk', 'desktop-1.2.0', T - 1000);
  session.run('ses_fork', '/fixture/desk', '0.4.1', T + 60000);
  const insert = db.prepare('INSERT INTO message VALUES (?, ?, ?)');
  insert.run('msg_a', 'ses_cli', message(T));
  // Epoch seconds, no cache block and no cwd of its own.
  insert.run('msg_b', 'ses_desktop', message(T / 1000, { tokens: { input: 7, output: 3 }, time: { created: T / 1000, completed: T / 1000 + 4 }, path: undefined, cost: 0 }));
  insert.run('msg_copy', 'ses_fork', message(T));
  insert.run('msg_open', 'ses_cli', message(T, { time: { created: T } }));
  insert.run('msg_user', 'ses_cli', JSON.stringify({ role: 'user', time: { created: T } }));
  insert.run('msg_bad', 'ses_cli', message(T, { time: { created: 'never', completed: 'never' } }));
  db.close();
  // The same message again in a channel database, and a file that is not a MiMo database.
  const channel = database(join(dir, 'mimocode-beta.db'));
  channel.prepare('INSERT INTO message VALUES (?, ?, ?)').run('msg_a', 'ses_cli', message(T));
  channel.close();
  database(join(dir, 'other.db')).close();

  const state = {};
  const first = await run(home, state);
  assert.equal(first.summary.found, true);
  assert.equal(first.summary.files, 2);
  assert.equal(first.summary.error, null);
  assert.deepEqual(first.rows.map((row) => row.extId), ['mimo-code:msg_a', 'mimo-code:msg_b', 'mimo-code:msg_a']);
  assert.deepEqual(first.rows[0], {
    source: 'mimo-code', extId: 'mimo-code:msg_a', at: new Date(T).toISOString(), provider: 'xiaomi', model: 'fixture-mimo',
    client: 'MiMo Code', project: 'mimo-app', branch: null, session: 'ses_cli', endpoint: 'mimo-code', status: 200, milliseconds: 2000,
    input: 1350, cached: 1000, cacheWrite: 250, cacheWrite1h: 0, output: 35, reasoning: 15, speed: null, geo: null, keyHint: null,
    knownCost: 0.25, agent: null, via: 'cli', account: null,
  });
  const desktop = first.rows[1];
  assert.deepEqual([desktop.via, desktop.at, desktop.milliseconds, desktop.input, desktop.cached, desktop.output, desktop.project, desktop.knownCost],
    ['desktop', new Date(T).toISOString(), 4000, 7, 0, 3, 'desk', null]);
  // The channel copy has no session row, so nothing says which front end started it.
  assert.equal(first.rows[2].via, null);

  const second = await run(home, state);
  assert.equal(second.rows.length, 0);
  assert.deepEqual(second.summary.keys, first.summary.keys);

  const again = new DatabaseSync(join(dir, 'mimocode.db'));
  again.prepare('UPDATE message SET data = ? WHERE id = ?').run(message(T + 5000), 'msg_open');
  again.close();
  const third = await run(home, state, { only: [join(dir, 'mimocode.db')] });
  assert.equal(third.summary.files, 1);
  assert.ok(third.rows.some((row) => row.extId === 'mimo-code:msg_open'));
});

test('MiMo Code honours XDG_DATA_HOME and an added folder, and reports a missing install', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-mimo-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  assert.equal((await run(home, {})).summary.found, false);
  for (const [base, id] of [[join(home, 'xdg'), 'msg_x'], [join(home, 'extra'), 'msg_e']]) {
    const db = database(join(base, 'mimocode', 'mimocode.db'));
    db.prepare('INSERT INTO message VALUES (?, ?, ?)').run(id, 'ses', message(1796000000000));
    db.close();
  }
  const result = await run(home, {}, { env: { XDG_DATA_HOME: join(home, 'xdg') }, extra: [{ source: 'mimo-code', path: join(home, 'extra'), label: 'work' }] });
  assert.deepEqual(result.rows.map((row) => [row.extId, row.account]), [['mimo-code:msg_x', null], ['mimo-code:msg_e', 'work']]);
});

test('a changed MiMo Code database sends only its new or changed rows, by time_updated or else by rowid', async (t) => {
  const T = 1796000000000;
  for (const timed of [true, false]) {
    const home = fs.mkdtempSync(join(tmpdir(), 'harbor-mimo-'));
    t.after(() => fs.rmSync(home, { force: true, recursive: true }));
    const file = join(home, '.local', 'share', 'mimocode', 'mimocode.db');
    fs.mkdirSync(join(file, '..'), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec(`CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, ${timed ? 'time_updated INTEGER NOT NULL, ' : ''}data TEXT NOT NULL)`);
    const insert = timed ? db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)') : db.prepare('INSERT INTO message VALUES (?, ?, ?)');
    const add = (id, data, time) => (timed ? insert.run(id, 'ses', time, data) : insert.run(id, 'ses', data));
    add('msg_1', message(T), 1);
    add('msg_2', message(T), 2);
    add('msg_3', message(T, { time: { created: T } }), 3);
    const state = {};
    const first = await run(home, state);
    assert.deepEqual(first.rows.map((row) => row.extId), ['mimo-code:msg_1', 'mimo-code:msg_2'], `timed ${timed}`);
    // A new message and the unfinished one completing are all a second run sends.
    add('msg_4', message(T), 4);
    db.prepare(`UPDATE message SET data = ?${timed ? ', time_updated = 5' : ''} WHERE id = 'msg_3'`).run(message(T));
    const second = await run(home, state, { only: [`${file}-wal`] });
    assert.deepEqual(second.rows.map((row) => row.extId).sort(), ['mimo-code:msg_3', 'mimo-code:msg_4'], `timed ${timed}`);
    assert.equal((await run(home, state)).rows.length, 0);
    db.close();
  }
});
