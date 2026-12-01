'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const { join } = require('node:path');
const { importDroid } = require('../desktop/importers/droid.cjs');

function tempHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), 'uh-droid-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

const when = new Date('2026-11-30T12:00:00Z');

function session(dir, id, settings, cwd) {
  fs.mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.settings.json`);
  fs.writeFileSync(file, JSON.stringify(settings));
  fs.utimesSync(file, when, when);
  if (cwd) fs.writeFileSync(join(dir, `${id}.jsonl`), `${JSON.stringify({ type: 'session_start', id, cwd })}\n{"type":"message"}\n`);
  return file;
}

async function run(home, options = {}, state = {}) {
  const rows = [];
  const states = {};
  const summary = await importDroid({
    home, env: {}, platform: 'darwin', state, onProgress() {}, ...options,
    commit({ rows: batch, states: saved }) {
      rows.push(...batch);
      Object.assign(states, saved);
    },
  });
  return { rows, state: { ...state, ...states }, summary };
}

test('Droid reads one session total per settings file and skips unchanged files', async (t) => {
  const home = tempHome(t);
  const dir = join(home, '.factory', 'sessions', '-fixture-droid-app');
  session(dir, 'a1b2c3', {
    model: 'custom:GLM-5.1-[Proxy]-0', providerLock: 'fixture', providerLockTimestamp: '2026-11-30T09:00:00Z',
    tokenUsage: { inputTokens: 100, outputTokens: 40, cacheCreationTokens: 20, cacheReadTokens: 1000, thinkingTokens: 5 },
  }, '/fixture/droid-app');
  session(dir, 'd4e5f6', { model: 'auto', effectiveFactoryRouterModel: { modelId: 'fixture-routed' }, tokenUsage: { inputTokens: 7, outputTokens: 3 } });
  session(dir, 'empty', { model: 'fixture', tokenUsage: { inputTokens: 0 } });
  session(join(home, '.factory', 'sessions'), 'flat', { model: 'fixture-flat', tokenUsage: { outputTokens: 2 } });

  const first = await run(home);
  assert.equal(first.summary.found, true);
  assert.equal(first.rows.length, 3);
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, 3);
  const byId = Object.fromEntries(first.rows.map((row) => [row.session, row]));
  assert.deepEqual({ ...byId.a1b2c3 }, {
    source: 'droid', extId: 'droid:a1b2c3:0.0.0.0.0', at: when.toISOString(), provider: 'fixture', model: 'GLM-5.1', client: 'Droid',
    project: 'droid-app', branch: null, session: 'a1b2c3', endpoint: 'droid', status: 200, milliseconds: null,
    input: 1120, cached: 1000, cacheWrite: 20, cacheWrite1h: 0, output: 45, reasoning: 5, speed: null, geo: null, keyHint: null,
    knownCost: null, agent: null, via: 'cli', seat: null, granularity: 'session', account: null,
  });
  assert.deepEqual([byId.d4e5f6.model, byId.d4e5f6.input, byId.d4e5f6.output, byId.d4e5f6.project], ['fixture-routed', 7, 3, null]);
  assert.equal(byId.flat.output, 2);

  const quiet = await run(home, {}, first.state);
  assert.equal(quiet.rows.length, 0);

  // A session that keeps going adds one row holding only its growth, at the file's new time.
  const later = new Date('2026-12-01T08:00:00Z');
  const file = session(dir, 'a1b2c3', {
    model: 'custom:GLM-5.1-[Proxy]-0', providerLock: 'fixture', providerLockTimestamp: '2026-11-30T09:00:00Z',
    tokenUsage: { inputTokens: 150, outputTokens: 60, cacheCreationTokens: 20, cacheReadTokens: 3000, thinkingTokens: 5 },
  });
  fs.utimesSync(file, later, later);
  const grown = await run(home, {}, quiet.state);
  assert.deepEqual(grown.rows.map((row) => [row.extId, row.input, row.cached, row.cacheWrite, row.output, row.reasoning, row.at, row.granularity]),
    [['droid:a1b2c3:100.40.1000.20.5', 2050, 2000, 0, 20, 0, later.toISOString(), 'session']]);
  assert.equal((await run(home, {}, grown.state)).rows.length, 0);
});

test('Droid honours FACTORY_DIR and added folders', async (t) => {
  const home = tempHome(t);
  const factory = join(home, 'factory-data');
  session(join(factory, 'sessions', 'p'), 'env1', { model: 'fixture', tokenUsage: { inputTokens: 1, outputTokens: 1 } });
  const other = tempHome(t);
  session(join(other, '.factory', 'sessions', 'p'), 'extra1', { model: 'fixture', tokenUsage: { inputTokens: 2, outputTokens: 2 } });
  const result = await run(home, { env: { FACTORY_DIR: factory }, extra: [{ source: 'droid', path: other, label: 'Work' }] });
  assert.deepEqual(result.rows.map((row) => [row.extId, row.account]).sort(), [['droid:env1:0.0.0.0.0', null], ['droid:extra1:0.0.0.0.0', 'Work']]);
});

test('Droid reads a hostile custom model name in linear time', async (t) => {
  const home = tempHome(t);
  const dir = join(home, '.factory', 'sessions', 'p');
  session(dir, 'tags', { model: 'custom:A-[x]-[y]B-[z-1--', tokenUsage: { inputTokens: 1 } });
  session(dir, 'hostile', { model: `custom:${'['.repeat(100000)}${'-'.repeat(100000)}x`, tokenUsage: { inputTokens: 2 } });
  const began = Date.now();
  const { rows } = await run(home);
  assert.ok(Date.now() - began < 1000);
  const byId = Object.fromEntries(rows.map((row) => [row.session, row.model]));
  assert.equal(byId.tags, 'A--B-[z-1');
  assert.equal(byId.hostile.length, 200001);
});

test('Droid never counts a session twice after its read position is forgotten', async (t) => {
  const home = tempHome(t);
  const dir = join(home, '.factory', 'sessions', 'p');
  session(dir, 'lost', { model: 'fixture', tokenUsage: { inputTokens: 1000 } });
  const first = await run(home);
  // The file was missing for one full read, so its state is gone when it comes back grown.
  session(dir, 'lost', { model: 'fixture', tokenUsage: { inputTokens: 1500 } });
  const back = await run(home);
  // The ledger keeps the first row of an id, so the same id again adds nothing.
  assert.deepEqual(back.rows.map((row) => row.extId), first.rows.map((row) => row.extId));
  const later = new Date('2026-12-01T08:00:00Z');
  fs.utimesSync(session(dir, 'lost', { model: 'fixture', tokenUsage: { inputTokens: 2000 } }), later, later);
  const grown = await run(home, {}, back.state);
  assert.deepEqual(grown.rows.map((row) => row.input), [500]);
  assert.equal(first.rows.some((row) => row.extId === grown.rows[0].extId), false);
});
