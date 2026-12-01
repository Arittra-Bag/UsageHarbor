'use strict';

// fixtures/mistral-vibe-unified.json is copied from CodeBurn (https://github.com/getagentseal/codeburn), MIT License,
// Copyright (c) 2026 AgentSeal. It is a real Vibe 2.25.8 store from a local API fixture. The legacy fixture is synthetic.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importMistralVibe } = require('../desktop/importers/mistral-vibe.cjs');
const unified = require('./fixtures/mistral-vibe-unified.json');

function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-vibe-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

function writeFiles(dir, files) {
  fs.rmSync(dir, { force: true, recursive: true });
  for (const [name, value] of Object.entries(files)) {
    fs.mkdirSync(join(dir, name, '..'), { recursive: true });
    fs.writeFileSync(join(dir, name), name.endsWith('.jsonl') ? value.map((line) => JSON.stringify(line)).join('\n') + '\n' : JSON.stringify(value));
  }
}

async function run(home, state = {}, env = {}) {
  const rows = [];
  const summary = await importMistralVibe({ home, env, state, commit: async (batch) => {
    rows.push(...batch.rows);
    Object.assign(state, batch.states);
  } });
  return { rows, state, summary };
}

const meta = (fields) => ({
  session_id: 'legacy-1', start_time: '2026-11-30T10:00:00+00:00', end_time: '2026-11-30T10:05:00.123000+00:00',
  environment: { working_directory: '/fixture/harbor' }, config: { active_model: 'devstral-small' },
  stats: { session_prompt_tokens: 1000, session_completion_tokens: 200, session_cost: 0.5 }, ...fields,
});

test('legacy Vibe sessions give session totals, subagents, and only growth on later reads', async (t) => {
  const home = tempHome(t);
  const root = join(home, '.vibe', 'logs', 'session');
  writeFiles(join(root, 'session_a'), { 'meta.json': meta(), 'messages.jsonl': [] });
  writeFiles(join(root, 'session_a', 'agents', 'helper'), {
    'meta.json': meta({ session_id: 'legacy-sub', stats: { session_prompt_tokens: 50, session_completion_tokens: 5 } }),
  });
  const first = await run(home);
  assert.equal(first.rows.length, 2);
  const [main, sub] = first.rows;
  assert.deepEqual([main.session, main.model, main.project, main.agent, main.granularity], ['legacy-1', 'devstral-small', 'harbor', 'main', 'session']);
  assert.deepEqual([main.input, main.cached, main.output, main.knownCost, main.at], [1000, 0, 200, 0.5, '2026-11-30T10:05:00.123Z']);
  assert.deepEqual([sub.session, sub.agent, sub.input, sub.output, sub.knownCost], ['legacy-sub', 'subagent', 50, 5, null]);
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, 2);

  assert.equal((await run(home, first.state)).rows.length, 0);

  writeFiles(join(root, 'session_a'), { 'meta.json': meta({ stats: { session_prompt_tokens: 1500, session_completion_tokens: 260, session_cost: 0.75 } }) });
  const grown = await run(home, first.state);
  assert.equal(grown.rows.length, 1);
  assert.deepEqual([grown.rows[0].input, grown.rows[0].output, grown.rows[0].knownCost], [500, 60, 0.25]);
  assert.notEqual(grown.rows[0].extId, main.extId);
});

test('unified Vibe stores read running totals from the snapshot and journal, cache inside input', async (t) => {
  const home = tempHome(t);
  const vibeHome = join(home, 'vibe-elsewhere');
  const session = join(vibeHome, 'logs', 'session', 'unified', unified.turn1.CURRENT.session_id);
  writeFiles(session, unified.turn1);
  const env = { VIBE_HOME: vibeHome };
  const first = await run(home, {}, env);
  assert.equal(first.rows.length, 1);
  const row = first.rows[0];
  assert.deepEqual([row.session, row.model, row.project, row.agent], [unified.turn1.CURRENT.session_id, 'mistral-medium-3.5', 'vibe-repro', 'main']);
  assert.deepEqual([row.input, row.cached, row.output, row.knownCost], [120, 80, 15, null]);

  assert.equal((await run(home, first.state, env)).rows.length, 0);

  // The second turn rotates the first journal segment away. Totals match CodeBurn's: 248 input with 144 cached, 25 output.
  writeFiles(session, unified.turn2);
  const second = await run(home, first.state, env);
  assert.equal(second.rows.length, 1);
  assert.deepEqual([second.rows[0].input, second.rows[0].cached, second.rows[0].output], [128, 64, 10]);
  assert.notEqual(second.rows[0].extId, row.extId);

  // Lost read positions give the session its first id again, which the ledger already has.
  const fresh = await run(home, {}, env);
  assert.equal(fresh.rows[0].extId, row.extId);
});

test('a unified generation outside the store is not followed', async (t) => {
  const home = tempHome(t);
  const session = join(home, '.vibe', 'logs', 'session', 'unified', 'bad');
  writeFiles(session, { ...unified.turn1, CURRENT: { ...unified.turn1.CURRENT, generation: '../../outside' } });
  const result = await run(home);
  assert.deepEqual([result.rows.length, result.summary.skipped], [0, 1]);
});

test('config.toml names the model for unpinned sessions, and a hostile one is read in linear time', async (t) => {
  const home = tempHome(t);
  const root = join(home, '.vibe', 'logs', 'session');
  writeFiles(join(root, 'session_a'), { 'meta.json': meta({ config: {} }) });
  fs.writeFileSync(join(home, '.vibe', 'config.toml'), '# fixture\n  active_model = "fixture-vibe"\n[models]\nactive_model = "nested"\n');
  assert.equal((await run(home)).rows[0].model, 'fixture-vibe');

  fs.writeFileSync(join(home, '.vibe', 'config.toml'), `${' \n'.repeat(200000)}x`);
  const began = Date.now();
  const { rows } = await run(home);
  assert.ok(Date.now() - began < 1000);
  assert.equal(rows[0].model, 'mistral-medium-3.5');
});

test('Vibe never counts a session twice after its read position is forgotten', async (t) => {
  const home = tempHome(t);
  const dir = join(home, '.vibe', 'logs', 'session', 'session_a');
  const stats = (tokens) => meta({ stats: { session_prompt_tokens: tokens, session_completion_tokens: 0 } });
  writeFiles(dir, { 'meta.json': stats(1000) });
  const first = await run(home);
  // The session was missing for one full read, so its state is gone when it comes back grown.
  writeFiles(dir, { 'meta.json': stats(1500) });
  const back = await run(home);
  // The ledger keeps the first row of an id, so the same id again adds nothing.
  assert.deepEqual(back.rows.map((row) => row.extId), first.rows.map((row) => row.extId));
  writeFiles(dir, { 'meta.json': stats(2000) });
  // 1500 and 2000 have the same length, so the file's time moves on to tell the runs apart on clocks with coarse ticks.
  const later = new Date(Date.now() + 2000);
  fs.utimesSync(join(dir, 'meta.json'), later, later);
  const grown = await run(home, back.state);
  assert.deepEqual(grown.rows.map((row) => row.input), [500]);
  assert.equal(first.rows.some((row) => row.extId === grown.rows[0].extId), false);
});
