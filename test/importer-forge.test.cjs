'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { importForge } = require('../desktop/importers/forge.cjs');

// Every fixture below is synthetic.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-forge-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

async function run(options) {
  const rows = [];
  const state = options.state || {};
  const summary = await importForge({
    env: {}, platform: 'darwin', extra: [], ...options, state,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { rows, state, summary };
}

const usage = (prompt, completion, cached, kind = 'actual') => ({
  prompt_tokens: { [kind]: prompt }, completion_tokens: { [kind]: completion }, cached_tokens: { [kind]: cached },
});
const reply = (u, calls) => ({ message: { text: { role: 'Assistant', content: '', model: 'fixture-model', ...(calls && { tool_calls: calls }) } }, usage: u });
const messages = [
  { message: { text: { role: 'User', content: 'fixture' } } },
  reply(usage(1200, 300, 200), [{ name: 'shell', call_id: 'call-1', arguments: {} }]),
  reply(usage(1500, 40, 1100)),
  reply(usage(900, 9, 0, 'approx')),
];

function database(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, '.forge.db'));
  db.exec(`CREATE TABLE conversations(conversation_id TEXT PRIMARY KEY NOT NULL, title TEXT, workspace_id BIGINT NOT NULL,
    context TEXT, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP, metrics TEXT)`);
  const insert = db.prepare('INSERT OR REPLACE INTO conversations VALUES (?, ?, ?, ?, ?, ?, NULL)');
  return {
    put: (id, list, updated) => insert.run(id, 'Fixture', '18446744073709551615', JSON.stringify({ conversation_id: id, messages: list }), '2026-11-30 10:00:00', updated),
    close: () => db.close(),
  };
}

test('Forge reads assistant usage from conversations and rereads only changed ones', async (t) => {
  const home = tempHome(t);
  const db = database(join(home, '.forge'));
  db.put('conv-1', messages, '2026-11-30 10:20:41.379094');
  db.put('conv-empty', [], null);
  const { rows, state, summary } = await run({ home });
  assert.equal(summary.found, true);
  assert.equal(summary.error, null);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.extId), ['forge:conv-1:call-1', 'forge:conv-1:fixture-model:1500:40:1100:1']);
  assert.deepEqual([rows[0].input, rows[0].cached, rows[0].output, rows[0].model, rows[0].session], [1200, 200, 300, 'fixture-model', 'conv-1']);
  assert.equal(rows[0].at, '2026-11-30T10:20:41.379Z');
  assert.equal((await run({ home, state })).rows.length, 0);

  db.put('conv-1', [...messages, reply(usage(2000, 70, 1400))], '2026-11-30 10:30:00');
  db.close();
  const next = await run({ home, state });
  assert.deepEqual(next.rows.map((row) => row.extId).slice(0, 2), rows.map((row) => row.extId));
  assert.equal(next.rows.length, 3);
  assert.equal(new Set(next.rows.map((row) => row.extId)).size, 3);
});

test('Forge honours FORGE_CONFIG', async (t) => {
  const home = tempHome(t);
  const dir = join(home, 'config', 'forge');
  const db = database(dir);
  db.put('conv-2', messages, '2026-11-30 11:00:00');
  db.close();
  const { rows } = await run({ home, env: { FORGE_CONFIG: dir }, platform: 'win32' });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].session, 'conv-2');
});
