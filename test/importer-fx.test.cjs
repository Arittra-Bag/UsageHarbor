'use strict';

// Every fixture below is synthetic, shaped like the usage-v2.json samples in tokscale's fx.rs tests.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importFx } = require('../desktop/importers/fx.cjs');

function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-fx-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

function writeSession(sessions, id, snapshot) {
  const dir = join(sessions, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(dir, 'session.json'), JSON.stringify({ id, workspace_root: '/fixture/harbor', created_at_ms: 1787196900000, updated_at_ms: 1787196905040 }));
  fs.writeFileSync(join(dir, 'usage-v2.json'), JSON.stringify({ schema_version: 1, session_id: id, snapshot: { schema_version: 2, ...snapshot } }));
}

async function run(home, state = {}, env = {}) {
  const rows = [];
  const summary = await importFx({ home, env, state, commit: async (batch) => {
    rows.push(...batch.rows);
    Object.assign(state, batch.states);
  } });
  return { rows, state, summary };
}

const glm = (input, cost) => ({
  model: 'zai/glm-5.2', total_cost: cost, input_tokens: input, output_tokens: 441, cache_read_tokens: 1069,
  cache_write_tokens: 7, reasoning_tokens: 3, request_count: 2,
});

test('fx snapshots give one session row per model, then only growth', async (t) => {
  const home = tempHome(t);
  const sessions = join(home, '.fx', 'sessions');
  writeSession(sessions, 'sess-123', { total_cost: 0.01, models: [glm(1539, 0.01), { model: 'idle', input_tokens: 0, output_tokens: 0 }] });
  writeSession(sessions, 'sess-456', {
    total_cost: 0.014, input_tokens: 2000, output_tokens: 800, cache_read_tokens: 500, cache_write_tokens: 10, reasoning_tokens: null, models: [],
  });
  const first = await run(home);
  assert.equal(first.rows.length, 2);
  const [one, two] = first.rows;
  assert.deepEqual([one.session, one.provider, one.model, one.project, one.granularity], ['sess-123', 'zai', 'glm-5.2', 'harbor', 'session']);
  assert.deepEqual([one.input, one.cached, one.cacheWrite, one.output, one.reasoning, one.knownCost], [1539 + 1069 + 7, 1069, 7, 441, 3, 0.01]);
  assert.equal(one.at, new Date(1787196905040).toISOString());
  assert.deepEqual([two.session, two.model, two.input, two.cached, two.output, two.reasoning], ['sess-456', null, 2510, 500, 800, 0]);
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, 2);

  assert.equal((await run(home, first.state)).rows.length, 0);

  writeSession(sessions, 'sess-123', { models: [glm(2039, 0.015)] });
  const grown = await run(home, first.state);
  assert.equal(grown.rows.length, 1);
  assert.deepEqual([grown.rows[0].input, grown.rows[0].output], [500, 0]);
  assert.ok(Math.abs(grown.rows[0].knownCost - 0.005) < 1e-12);

  // Lost read positions give each session its first id again, which the ledger already has.
  const fresh = await run(home, {});
  assert.deepEqual(fresh.rows.map((row) => row.extId), first.rows.map((row) => row.extId));
});

test('FX_HOME moves the sessions folder and a broken snapshot is skipped', async (t) => {
  const home = tempHome(t);
  const fxHome = join(home, 'profile');
  writeSession(join(fxHome, 'sessions'), 'sess-789', { models: [glm(100, 0.001)] });
  fs.mkdirSync(join(fxHome, 'sessions', 'broken'));
  fs.writeFileSync(join(fxHome, 'sessions', 'broken', 'usage-v2.json'), '{broken accounting');
  const result = await run(home, {}, { FX_HOME: fxHome });
  assert.deepEqual([result.rows.length, result.rows[0].session, result.summary.skipped], [1, 'sess-789', 1]);
});

test('fx never counts a session twice after its read position is forgotten', async (t) => {
  const home = tempHome(t);
  const sessions = join(home, '.fx', 'sessions');
  writeSession(sessions, 'sess-lost', { models: [glm(1000, 0.01)] });
  const first = await run(home);
  // The file was missing for one full read, so its state is gone when it comes back grown.
  writeSession(sessions, 'sess-lost', { models: [glm(1500, 0.015)] });
  const back = await run(home);
  // The ledger keeps the first row of an id, so the same id again adds nothing.
  assert.deepEqual(back.rows.map((row) => row.extId), first.rows.map((row) => row.extId));
  writeSession(sessions, 'sess-lost', { models: [glm(2000, 0.02)] });
  const grown = await run(home, back.state);
  assert.deepEqual(grown.rows.map((row) => row.input), [500]);
  assert.equal(first.rows.some((row) => row.extId === grown.rows[0].extId), false);
});
