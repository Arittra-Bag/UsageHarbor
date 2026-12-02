'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join, dirname } = require('node:path');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { importOpenCode } = require('../desktop/importers/opencode.cjs');

function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-opencode-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

const message = (id, extra = {}) => ({
  id, sessionID: 'ses_fixture', role: 'assistant', modelID: 'fixture-model', providerID: 'fixture-provider', cost: 0.5,
  tokens: { input: 100, output: 20, reasoning: 15, cache: { read: 1000, write: 250 } },
  time: { created: 1796000000000, completed: 1796000002000 }, path: { cwd: '/fixture/oc-project', root: '/' }, ...extra,
});

function database(file, ids) {
  fs.mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL,
    time_updated INTEGER NOT NULL, data TEXT NOT NULL)`);
  const insert = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)');
  ids.forEach((id, index) => insert.run(id, 'ses_fixture', index, index + 10, JSON.stringify(message(id))));
  db.close();
}

function legacyFile(dir, session, data) {
  const file = join(dir, 'storage', 'message', session, `${data.id}.json`);
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
  return file;
}

async function run(home, env, state = {}, only) {
  const rows = [];
  const states = { ...state };
  const summary = await importOpenCode({
    home, env, platform: process.platform, state, only,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(states, batch.states);
    },
  });
  return { rows, state: states, summary };
}

test('OpenCode reads channel databases, OPENCODE_DB and the legacy JSON store, one extId per call', async (t) => {
  const home = tempHome(t);
  const dir = join(home, '.local', 'share', 'opencode');
  database(join(dir, 'opencode.db'), ['msg_a']);
  database(join(dir, 'opencode-stable.db'), ['msg_a', 'msg_b']);
  database(join(home, 'elsewhere', 'custom.db'), ['msg_c']);
  fs.writeFileSync(join(dir, 'opencode-stable.db-shm'), '');
  legacyFile(dir, 'ses_fixture', message('msg_a'));
  legacyFile(dir, 'ses_old', { ...message('msg_d', { modelID: 'old-model' }), sessionID: undefined });
  legacyFile(dir, 'ses_old', { id: 'msg_u', role: 'user', time: { created: 1 } });
  const env = { OPENCODE_DB: join(home, 'elsewhere', 'custom.db') };

  const first = await run(home, env);
  assert.equal(first.summary.error, null);
  assert.equal(first.summary.found, true);
  assert.equal(first.rows.length, 6);
  // The ledger keeps one call per extId, so the copies of msg_a count once.
  const calls = new Map(first.rows.map((row) => [row.extId, row]));
  assert.deepEqual([...calls.keys()].sort(), ['opencode:msg_a', 'opencode:msg_b', 'opencode:msg_c', 'opencode:msg_d']);
  const old = calls.get('opencode:msg_d');
  assert.deepEqual([old.model, old.session, old.project, old.input, old.cached, old.cacheWrite, old.output, old.knownCost],
    ['old-model', 'ses_old', 'oc-project', 1350, 1000, 250, 35, 0.5]);
  // One read state per legacy session folder, not one per message file.
  assert.deepEqual(Object.keys(first.state).filter((key) => key.startsWith('opencode:json:')).sort(),
    ['ses_fixture', 'ses_old'].map((session) => `opencode:json:${join(dir, 'storage', 'message', session)}`));

  const again = await run(home, env, first.state);
  assert.equal(again.rows.length, 0);
});

test('OpenCode honours XDG_DATA_HOME, a relative OPENCODE_DB, and quick runs of one legacy session', async (t) => {
  const home = tempHome(t);
  const dir = join(home, 'xdg', 'opencode');
  database(join(dir, 'custom', 'my.db'), ['msg_x']);
  legacyFile(dir, 'ses_a', message('msg_y'));
  legacyFile(dir, 'ses_b', message('msg_w'));
  const env = { XDG_DATA_HOME: join(home, 'xdg'), OPENCODE_DB: join('custom', 'my.db') };

  const first = await run(home, env);
  assert.deepEqual(first.rows.map((row) => row.extId).sort(), ['opencode:msg_w', 'opencode:msg_x', 'opencode:msg_y']);
  assert.ok(first.summary.roots.includes(join(dir, 'storage', 'message')));

  // A quick run reads the changed file's session folder again whole, and no other.
  const changed = legacyFile(dir, 'ses_a', message('msg_z'));
  const quick = await run(home, env, first.state, [changed]);
  assert.deepEqual(quick.rows.map((row) => row.extId).sort(), ['opencode:msg_y', 'opencode:msg_z']);
  assert.deepEqual(quick.summary.keys, [`opencode:json:${join(dir, 'storage', 'message', 'ses_a')}`]);
});
