'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importCodex } = require('../desktop/importers/codex.cjs');
const { seatHash: seat } = require('../desktop/importers/jsonl.cjs');

// Every fixture below is synthetic.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-codex-v2-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

const text = (lines) => lines.map((line) => JSON.stringify(line) + '\n').join('');

function write(file, lines) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, text(lines));
}

async function run(home, state = {}, env = {}) {
  const rows = [];
  const summary = await importCodex({
    home, env, platform: process.platform, state,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { rows, state, summary };
}

const at = (minute) => `2026-12-01T09:${String(minute).padStart(2, '0')}:00.000Z`;
const meta = (id, extra = {}) => ({ timestamp: at(0), type: 'session_meta', payload: { id, cwd: '/fixture/work/codex-app', model_provider: 'openai', ...extra } });
const turn = (minute) => ({ timestamp: at(minute), type: 'turn_context', payload: { cwd: '/fixture/work/codex-app', model: 'fixture-gpt' } });
const usage = (input, cached, output) => ({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0, total_tokens: input + output });
const record = (minute, id, u = usage(100, 40, 10)) => ({ timestamp: at(minute), ordinal: minute, type: 'token_usage_record', payload: { response_id: id, usage: u, thread_token_usage: u } });
const session = (id, extra) => [meta(id, extra), turn(1), record(2, `resp_${id}`)];
const codexFile = (home, name) => join(home, '.codex', 'sessions', '2026', '12', '01', name);
const full = { originator: 'Codex Desktop', source: 'vscode', creator_account_id: 'fixture-workspace', git: { branch: 'fixture-branch', commit_hash: 'f00' } };

test('Codex rows carry branch, agent, via and seat from session_meta, and a second run adds nothing', async (t) => {
  const home = tempHome(t);
  write(codexFile(home, 'rollout-main.jsonl'), [...session('fixture-main', full), record(3, 'resp_fixture-main-2', usage(200, 0, 20))]);
  const first = await run(home);
  assert.equal(first.summary.rows, 2);
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, 2);
  assert.deepEqual({ ...first.rows[0] }, {
    source: 'codex', extId: 'resp_fixture-main', at: at(2), provider: 'openai', model: 'fixture-gpt', client: 'Codex', project: 'codex-app',
    branch: 'fixture-branch', session: 'fixture-main', endpoint: 'codex', status: 200, milliseconds: null, input: 100, cached: 40, cacheWrite: 0,
    cacheWrite1h: 0, output: 10, reasoning: 0, speed: null, geo: null, keyHint: null, knownCost: null, agent: 'main',
    via: 'desktop', seat: seat('fixture-workspace'), account: null,
  });
  // Lines appended later resume from the saved context and keep the fields.
  fs.appendFileSync(codexFile(home, 'rollout-main.jsonl'), text([record(4, 'resp_fixture-main-3')]));
  const again = await run(home, first.state);
  assert.deepEqual(again.rows.map((row) => [row.extId, row.branch, row.agent, row.via, row.seat]),
    [['resp_fixture-main-3', 'fixture-branch', 'main', 'desktop', seat('fixture-workspace')]]);
  assert.equal((await run(home, again.state)).rows.length, 0);
});

test('Codex subagent threads are marked, and a replayed parent session_meta does not replace the file\'s own', async (t) => {
  const home = tempHome(t);
  const parent = meta('fixture-parent', { originator: 'codex_cli_rs', source: 'cli', creator_account_id: 'fixture-other', git: { branch: 'parent-branch' } });
  write(codexFile(home, 'rollout-spawn.jsonl'), [
    meta('fixture-spawn', { ...full, source: { subagent: { thread_spawn: { parent_thread_id: 'fixture-parent', depth: 1 } } } }),
    parent, turn(1), record(2, 'resp_spawn'),
  ]);
  write(codexFile(home, 'rollout-guardian.jsonl'), session('fixture-guardian', { ...full, source: { subagent: { other: 'guardian' } } }));
  write(codexFile(home, 'rollout-review.jsonl'), session('fixture-review', { ...full, source: { subagent: 'review' } }));
  const { rows } = await run(home);
  assert.equal(rows.length, 3);
  for (const row of rows) assert.deepEqual([row.agent, row.branch, row.via, row.seat], ['subagent', 'fixture-branch', 'desktop', seat('fixture-workspace')]);
});

test('Codex originator values map to a front end, unknown ones are kept, and missing fields are left out', async (t) => {
  const home = tempHome(t);
  const expected = {
    codex_cli_rs: 'cli', 'codex-tui': 'cli', codex_vscode: 'vscode', 'Codex Desktop': 'desktop', codex_sdk_ts: 'sdk',
    'T3 Code': 't3-code', t3code_desktop: 't3-code', codex_exec: 'codex_exec', constructor: 'constructor',
  };
  Object.keys(expected).forEach((originator, index) => write(codexFile(home, `rollout-via-${index}.jsonl`), session(`fixture-via-${index}`, { originator })));
  write(codexFile(home, 'rollout-bare.jsonl'), session('fixture-bare', { originator: '', creator_account_id: 7, git: {} }));
  const { rows } = await run(home);
  const bySession = new Map(rows.map((row) => [row.session, row]));
  Object.values(expected).forEach((via, index) => assert.equal(bySession.get(`fixture-via-${index}`).via, via));
  const bare = bySession.get('fixture-bare');
  assert.deepEqual([bare.branch, bare.agent, 'via' in bare, 'seat' in bare], [null, null, false, false]);
});

test('Codex archived, .jsonl.zst and CODEX_HOME rollouts carry the same fields', async (t) => {
  const home = tempHome(t);
  const other = join(home, 'elsewhere');
  write(join(other, 'archived_sessions', 'rollout-archived.jsonl'), session('fixture-archived', full));
  const zipped = typeof zlib.zstdCompressSync === 'function';
  if (zipped) {
    fs.mkdirSync(join(other, 'sessions'), { recursive: true });
    fs.writeFileSync(join(other, 'sessions', 'rollout-zipped.jsonl.zst'), zlib.zstdCompressSync(Buffer.from(text(session('fixture-zipped', full)))));
  }
  const first = await run(home, {}, { CODEX_HOME: other });
  assert.deepEqual(first.rows.map((row) => row.session).sort(), ['fixture-archived', ...(zipped ? ['fixture-zipped'] : [])]);
  for (const row of first.rows) assert.deepEqual([row.branch, row.agent, row.via, row.seat], ['fixture-branch', 'main', 'desktop', seat('fixture-workspace')]);
  assert.equal((await run(home, first.state, { CODEX_HOME: other })).rows.length, 0);
});
