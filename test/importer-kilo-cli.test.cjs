'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { importKiloCli } = require('../desktop/importers/kilo-cli.cjs');

// Every fixture below is synthetic, shaped like the message.data blob in splitrail's Kilo CLI tests.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-kilo-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

function kiloDb(file, messages) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL,
    time_updated INTEGER NOT NULL, data TEXT NOT NULL)`);
  const insert = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)');
  for (const [id, session, updated, data] of messages) insert.run(id, session, updated, updated, JSON.stringify(data));
  db.close();
}

const assistant = (extra = {}) => ({
  role: 'assistant', modelID: 'minimax/minimax-m2.5:free', providerID: 'kilo', cost: 0.25, path: { cwd: '/fixture/kilo-project' },
  time: { created: 1796000000000, completed: 1796000001500 },
  tokens: { total: 1395, input: 100, output: 20, reasoning: 25, cache: { read: 1000, write: 250 } }, ...extra,
});

async function run(options, state = {}) {
  const rows = [];
  const summary = await importKiloCli({
    env: {}, platform: 'darwin', state, ...options,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { summary, rows, state };
}

test('Kilo CLI reads kilo.db and channel databases and resumes from its watermark', async (t) => {
  const home = tempHome(t);
  const dir = join(home, '.local', 'share', 'kilo');
  kiloDb(join(dir, 'kilo.db'), [
    ['msg_a', 'ses_one', 10, assistant()],
    ['msg_b', 'ses_one', 11, { role: 'user', time: { created: 1 } }],
    ['msg_c', 'ses_one', 12, assistant({ time: { created: 1796000000000 } })],
    ['msg_d', 'ses_one', 13, assistant({ providerID: 'anthropic', modelID: 'fixture-sonnet', cost: 0 })],
  ]);
  kiloDb(join(dir, 'kilo-canary.db'), [['msg_e', 'ses_two', 5, assistant()]]);
  fs.writeFileSync(join(dir, 'kilo.db-wal'), '');

  const first = await run({ home });
  assert.equal(first.summary.found, true);
  assert.equal(first.summary.files, 2);
  assert.deepEqual(first.rows.map((row) => row.extId), ['kilo-cli:msg_e', 'kilo-cli:msg_a', 'kilo-cli:msg_d']);
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, 3);
  const [, a, d] = first.rows;
  assert.deepEqual({ ...a }, {
    source: 'kilo-cli', extId: 'kilo-cli:msg_a', at: new Date(1796000000000).toISOString(), provider: 'minimax',
    model: 'minimax/minimax-m2.5:free', client: 'Kilo CLI', project: 'kilo-project', branch: null, session: 'ses_one',
    endpoint: 'kilo-cli', status: 200, milliseconds: 1500, input: 1350, cached: 1000, cacheWrite: 250, cacheWrite1h: 0,
    output: 45, reasoning: 25, speed: null, geo: null, keyHint: null, knownCost: 0.25, agent: null, account: null,
  });
  assert.deepEqual([d.provider, d.model, d.knownCost], ['anthropic', 'fixture-sonnet', null]);
  assert.deepEqual(first.state[`kilo-cli:${join(dir, 'kilo.db')}:message`], { time: 13, id: 'msg_d' });

  const again = await run({ home }, first.state);
  assert.equal(again.rows.length, 0);
});

test('Kilo CLI honours XDG_DATA_HOME and added folders', async (t) => {
  const home = tempHome(t);
  const xdg = join(home, 'xdg');
  kiloDb(join(xdg, 'kilo', 'kilo.db'), [['msg_x', 'ses_x', 1, assistant()]]);
  kiloDb(join(home, 'backup', 'kilo', 'kilo.db'), [['msg_y', 'ses_y', 1, assistant()]]);
  const extra = [{ source: 'kilo-cli', path: join(home, 'backup'), label: 'Backup' }];
  const { rows } = await run({ home, env: { XDG_DATA_HOME: xdg }, extra });
  assert.deepEqual(rows.map((row) => [row.extId, row.account]), [['kilo-cli:msg_x', null], ['kilo-cli:msg_y', 'Backup']]);
});

test('Kilo CLI reports nothing found without a database', async (t) => {
  const { summary, rows } = await run({ home: tempHome(t) });
  assert.equal(summary.found, false);
  assert.equal(rows.length, 0);
});
