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

async function run(home, env, state = {}, only, ledger) {
  const rows = [];
  const drops = [];
  const states = { ...state };
  const summary = await importOpenCode({
    home, env, platform: process.platform, state, only,
    commit: async (batch) => {
      rows.push(...batch.rows);
      drops.push(...(batch.drop ?? []));
      Object.assign(states, batch.states);
      ledger?.commitImport(batch);
    },
  });
  return { rows, drops, state: states, summary };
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

// Shapes follow OpenCode 2.4.3: session_v2.fork_session_id, and a compaction row with status, model, cost and tokens.
function forkedDatabase(home) {
  const file = join(home, '.local', 'share', 'opencode', 'opencode.db');
  fs.mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT, fork_session_id TEXT, time_created INTEGER NOT NULL);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL)`);
  db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?)').run('ses_root', '/fixture/oc-project', null, 1000);
  db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?)').run('ses_fork', '/fixture/oc-project', 'ses_root', 5000);
  const insert = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)');
  const model = { id: 'fixture-model', providerID: 'fixture-provider' };
  const reply = { model, cost: 0.5, tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: 1796000000000, completed: 1796000002000 } };
  const compaction = (status, tokens) => ({ status, reason: 'auto', model, cost: 0.25, tokens, time: { created: 1796000003000 } });
  insert.run('msg_root', 'ses_root', 'assistant', 1, 2000, 2000, JSON.stringify(reply));
  insert.run('msg_copy', 'ses_fork', 'assistant', 1, 2000, 5000, JSON.stringify(reply));
  insert.run('msg_new', 'ses_fork', 'assistant', 2, 6000, 6000, JSON.stringify(reply));
  insert.run('cmp_paid', 'ses_root', 'compaction', 2, 3000, 3000, JSON.stringify(compaction('completed', { input: 300, output: 40, reasoning: 5, cache: { read: 1000, write: 0 } })));
  insert.run('cmp_free', 'ses_root', 'compaction', 3, 3100, 3100, JSON.stringify(compaction('completed', { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })));
  insert.run('cmp_open', 'ses_root', 'compaction', 4, 3200, 3200, JSON.stringify(compaction('running', { input: 9, output: 9, reasoning: 0, cache: { read: 0, write: 0 } })));
  db.close();
  return file;
}

test('OpenCode counts a compaction that cost tokens and leaves out messages a fork copied', async (t) => {
  const home = tempHome(t);
  forkedDatabase(home);
  const { rows, drops } = await run(home, {});
  assert.deepEqual(rows.map((row) => row.extId).sort(), ['opencode:cmp_paid', 'opencode:msg_new', 'opencode:msg_root']);
  assert.deepEqual(drops, [{ source: 'opencode', extId: 'opencode:msg_copy' }]);
  const paid = rows.find((row) => row.extId === 'opencode:cmp_paid');
  assert.deepEqual([paid.input, paid.cached, paid.output, paid.reasoning, paid.knownCost, paid.model, paid.at],
    [1300, 1000, 45, 5, 0.25, 'fixture-model', '2026-11-30T00:53:23.000Z']);
});

// What 2.0.1 left behind: one call per assistant message under opencode:<message id>, the fork's copy among them, and a
// read position past every row under the old key.
test('an upgrade reads OpenCode once more, keeps every stored id and drops the stored fork copy', async (t) => {
  const { openLedger } = require('../desktop/ledger.cjs');
  const home = tempHome(t);
  const file = forkedDatabase(home);
  const ledgerFile = join(home, 'ledger.sqlite');
  const ledger = openLedger(ledgerFile);
  const stored = (id) => ({ source: 'opencode', extId: `opencode:${id}`, at: '2026-11-30T00:53:20.000Z', provider: 'fixture-provider',
    model: 'fixture-model', client: 'OpenCode', session: 'ses', endpoint: 'opencode', status: 200, input: 100, cached: 0, cacheWrite: 0, output: 20, knownCost: 0.5 });
  ledger.insert(['msg_root', 'msg_copy', 'msg_new'].map(stored));
  ledger.commitImport({ rows: [], states: { [`opencode:${file}:session_message`]: { time: 9999, id: 'zzz' } } });

  const first = await run(home, {}, ledger.getStates(), undefined, ledger);
  const db = new DatabaseSync(ledgerFile);
  const calls = () => db.prepare('SELECT ext_id FROM calls ORDER BY ext_id').all().map((row) => row.ext_id);
  assert.deepEqual(calls(), ['opencode:cmp_paid', 'opencode:msg_new', 'opencode:msg_root']);
  assert.deepEqual({ ...db.prepare('SELECT sum(calls) AS calls, sum(input) AS input FROM rollup').get() }, { calls: 3, input: 1500 });
  assert.equal(first.rows.length, 3);

  // The new position holds: nothing is read or dropped again, and a full run forgets the old key.
  const again = await run(home, {}, ledger.getStates(), undefined, ledger);
  assert.deepEqual([again.rows.length, again.drops.length], [0, 0]);
  ledger.pruneStates(['opencode:'], again.summary.keys);
  assert.deepEqual(Object.keys(ledger.getStates()), [`opencode:${file}:session_message:2`]);
  assert.deepEqual(calls(), ['opencode:cmp_paid', 'opencode:msg_new', 'opencode:msg_root']);
  db.close();
  ledger.close();
});
