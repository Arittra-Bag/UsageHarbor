'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importJcode } = require('../desktop/importers/jcode.cjs');

// Every fixture below is synthetic. The record shapes follow the tests in tokscale's jcode parser (MIT).
async function run(home, state, options = {}) {
  const rows = [];
  const summary = await importJcode({
    home, env: {}, platform: process.platform, state, ...options,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { summary, rows };
}

function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-jcode-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

const snapshot = {
  id: 'session_fixture', provider_key: 'anthropic-api-key', model: 'fixture-sonnet', working_dir: '/fixture/work/jcode-app',
  messages: [
    { id: 'user_1', role: 'user', timestamp: '2026-06-16T12:00:00Z', content: [] },
    { id: 'a1', role: 'assistant', timestamp: '2026-06-16T12:00:01Z', tool_duration_ms: 1234,
      token_usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 800, cache_creation_input_tokens: 50, reasoning_output_tokens: 25 } },
    { id: 'a2', role: 'assistant', timestamp: '2026-06-16T12:00:02Z', token_usage: { input_tokens: 19347, output_tokens: 71, cache_read_input_tokens: 15872 } },
    { id: 'a-bad', role: 'assistant', timestamp: '2026-06-16T12:00:03Z', token_usage: 'corrupt' },
    { id: 'a-zero', role: 'assistant', timestamp: '2026-06-16T12:00:03Z', token_usage: { input_tokens: 0, output_tokens: 0 } },
    { role: 'assistant', timestamp: '2026-06-16T12:00:03Z', token_usage: { input_tokens: 5, output_tokens: 5 } },
  ],
};
const journalLine = (id, model) => JSON.stringify({
  ...(model ? { meta: { provider_key: 'openai', model, working_dir: '/fixture/work/journal-app' } } : {}),
  append_messages: [{ id, role: 'assistant', timestamp: '2026-06-16T12:00:05Z', token_usage: { input_tokens: 200, output_tokens: 20, cache_read_input_tokens: 50 } }],
});

test('Jcode reads the snapshot and its journal, splits the cache by usage shape and adds nothing on a second run', async (t) => {
  const home = tempHome(t);
  const dir = join(home, '.jcode', 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const file = join(dir, 'session_fixture.json');
  fs.writeFileSync(file, JSON.stringify(snapshot));
  fs.writeFileSync(join(dir, 'not-a-session.json'), JSON.stringify(snapshot));
  fs.writeFileSync(join(dir, 'session_fixture.journal.jsonl'), journalLine('j1', 'journal-model') + '\n{"append_mess');

  const state = {};
  const first = await run(home, state);
  assert.equal(first.summary.found, true);
  assert.equal(first.summary.files, 1);
  assert.equal(first.summary.skipped, 1);
  assert.deepEqual(first.rows.map((row) => [row.extId, row.input, row.cached, row.cacheWrite, row.output, row.reasoning]), [
    ['jcode:session_fixture:a1', 2050, 800, 50, 300, 25],
    ['jcode:session_fixture:a2', 19347, 15872, 0, 71, null],
    ['jcode:session_fixture:j1', 200, 50, 0, 20, null],
  ]);
  assert.deepEqual(first.rows[0], {
    source: 'jcode', extId: 'jcode:session_fixture:a1', at: '2026-06-16T12:00:01.000Z', provider: 'anthropic-api-key', model: 'fixture-sonnet',
    client: 'Jcode', project: 'jcode-app', branch: null, session: 'session_fixture', endpoint: 'jcode', status: 200, milliseconds: null,
    input: 2050, cached: 800, cacheWrite: 50, cacheWrite1h: 0, output: 300, reasoning: 25, speed: null, geo: null, keyHint: null,
    knownCost: null, agent: null, via: 'cli', account: null,
  });
  assert.deepEqual([first.rows[2].provider, first.rows[2].model, first.rows[2].project], ['openai', 'journal-model', 'journal-app']);
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, first.rows.length);

  assert.equal((await run(home, state)).rows.length, 0);

  // A journal append alone brings the session back, and a quick run finds it from the journal's path.
  const journal = join(dir, 'session_fixture.journal.jsonl');
  fs.writeFileSync(journal, journalLine('j1', 'journal-model') + '\n' + journalLine('j2') + '\n');
  const third = await run(home, state, { only: [journal] });
  assert.deepEqual(third.rows.map((row) => row.extId).slice(-2), ['jcode:session_fixture:j1', 'jcode:session_fixture:j2']);
  assert.equal(third.rows.at(-1).model, 'journal-model');
});

test('Jcode honours JCODE_HOME and an added folder, and reports a missing install', async (t) => {
  const home = tempHome(t);
  assert.equal((await run(home, {})).summary.found, false);
  for (const base of [join(home, 'custom'), join(home, 'extra', '.jcode')]) {
    fs.mkdirSync(join(base, 'sessions'), { recursive: true });
    // No id in the file, so the file name names the session.
    fs.writeFileSync(join(base, 'sessions', 'session_named.json'), JSON.stringify({ ...snapshot, id: undefined, messages: snapshot.messages.slice(1, 2) }));
  }
  const result = await run(home, {}, { env: { JCODE_HOME: join(home, 'custom') }, extra: [{ source: 'jcode', path: join(home, 'extra'), label: 'work' }] });
  assert.deepEqual(result.rows.map((row) => [row.extId, row.account]), [['jcode:session_named:a1', null], ['jcode:session_named:a1', 'work']]);
});

// Jcode 1.4 adds prompt_tokens (the whole prompt of the request) and request_elapsed_ms to a message's token_usage.
test('Jcode takes the whole prompt from prompt_tokens when the record has it', async (t) => {
  const home = tempHome(t);
  const file = join(home, '.jcode', 'sessions', 'session_prompt.json');
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...snapshot, id: 'session_prompt', messages: [
    // Reads kept apart from input_tokens with no cache write, which the usage shape alone reads as counted inside.
    { id: 'p1', role: 'assistant', timestamp: '2026-12-01T12:00:01Z',
      token_usage: { prompt_tokens: 2600, input_tokens: 1800, output_tokens: 90, cache_read_input_tokens: 800, request_elapsed_ms: 4200 } },
    { id: 'p2', role: 'assistant', timestamp: '2026-12-01T12:00:02Z',
      token_usage: { prompt_tokens: 1800, input_tokens: 1800, output_tokens: 90, cache_read_input_tokens: 800 } },
  ] }));
  const { rows } = await run(home, {});
  assert.deepEqual(rows.map((row) => [row.extId, row.input, row.cached, row.output, row.milliseconds]), [
    ['jcode:session_prompt:p1', 2600, 800, 90, 4200], ['jcode:session_prompt:p2', 1800, 800, 90, null],
  ]);
});
