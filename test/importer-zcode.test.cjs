'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { importZCode } = require('../desktop/importers/zcode.cjs');

// Synthetic database with the model_usage and session columns ZCode 0.16 writes.
function fixture(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-zcode-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  const file = join(home, '.zcode', 'cli', 'db', 'db.sqlite');
  fs.mkdirSync(join(file, '..'), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT NOT NULL);
    CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT, model_id TEXT NOT NULL,
      provider_id TEXT, status TEXT, input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
      cache_creation_input_tokens INTEGER, cache_read_input_tokens INTEGER, computed_total_tokens INTEGER,
      started_at INTEGER NOT NULL, completed_at INTEGER);
    INSERT INTO session VALUES ('ses_1', '/fixture/projects/harbor');`);
  const insert = db.prepare('INSERT INTO model_usage VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  // Reasoning inside output (total = input + output).
  insert.run('mu_1', 'ses_1', 'GLM-5.2', 'builtin:zai-coding-plan', 'completed', 100, 20, 5, 0, 64, 120, 1764496800000, 1764496802500);
  // Reasoning on top of output (total counts it separately).
  insert.run('mu_2', 'ses_1', 'GLM-5.2', null, 'completed', 50, 10, 4, 6, 0, 64, 1764496900000, 1764496901000);
  // Still running and an empty failed call: not read.
  insert.run('mu_3', 'ses_1', 'GLM-5.2', null, 'running', 70, 0, 0, 0, 0, null, 1764497000000, null);
  insert.run('mu_4', 'ses_1', 'GLM-5.2', null, 'completed', 0, 0, 0, 0, 0, 0, 1764497100000, 1764497100001);
  db.close();
  return { home, file };
}

async function run(home, state = {}) {
  const rows = [];
  const summary = await importZCode({
    home, env: {}, platform: 'darwin', state,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { summary, rows, state };
}

test('ZCode requests map tokens, skip unfinished calls and resume from the saved cursor', async (t) => {
  const { home, file } = fixture(t);
  const first = await run(home);
  assert.equal(first.summary.found, true);
  assert.equal(first.summary.error, null);
  assert.deepEqual(first.rows.map((row) => row.extId), ['zcode:mu_1', 'zcode:mu_2']);
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, 2);
  assert.deepEqual(first.rows[0], {
    source: 'zcode', extId: 'zcode:mu_1', at: '2025-11-30T10:00:00.000Z', provider: 'builtin:zai-coding-plan', model: 'GLM-5.2',
    client: 'ZCode', project: 'harbor', branch: null, session: 'ses_1', endpoint: 'zcode', status: 200, milliseconds: 2500,
    input: 100, cached: 64, cacheWrite: 0, cacheWrite1h: 0, output: 20, reasoning: 5, speed: null, geo: null, keyHint: null,
    knownCost: null, agent: null, account: null,
  });
  assert.deepEqual([first.rows[1].provider, first.rows[1].input, first.rows[1].cacheWrite, first.rows[1].output], ['zai', 50, 6, 14]);

  const again = await run(home, first.state);
  assert.equal(again.rows.length, 0);

  // The running call finishes later and is read on the next run.
  const db = new DatabaseSync(file);
  db.exec("UPDATE model_usage SET status = 'completed', output_tokens = 9, completed_at = 1764497200000 WHERE id = 'mu_3'");
  db.close();
  const later = await run(home, first.state);
  assert.deepEqual(later.rows.map((row) => [row.extId, row.input, row.output]), [['zcode:mu_3', 70, 9]]);
});

test('ZCode reads an added folder and reports a missing database as not found', async (t) => {
  const { home } = fixture(t);
  const empty = fs.mkdtempSync(join(tmpdir(), 'harbor-zcode-empty-'));
  t.after(() => fs.rmSync(empty, { force: true, recursive: true }));
  assert.equal((await run(empty)).summary.found, false);
  const rows = [];
  await importZCode({
    home: empty, env: {}, platform: 'win32', state: {}, commit: async (batch) => rows.push(...batch.rows),
    extra: [{ source: 'zcode', path: join(home, '.zcode'), label: 'work' }],
  });
  assert.deepEqual(rows.map((row) => [row.extId, row.account]), [['zcode:mu_1', 'work'], ['zcode:mu_2', 'work']]);
});
