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

// The switch card's copy of a session: the default folder's rollout at 97%, an added folder on another account at 5%.
const { copySession, noteCopy } = require('../desktop/switch.cjs');
async function switched(t) {
  const home = tempHome(t);
  const T = Date.now() - 3600000;
  const iso = (ms) => new Date(ms).toISOString();
  const sid = '11111111-2222-4333-8444-555555555555';
  const count = (ms, pct) => ({ timestamp: iso(ms), type: 'event_msg', payload: { type: 'token_count',
    rate_limits: { primary: { used_percent: pct, window_minutes: 300, resets_at: Math.floor((T + 3 * 3600000) / 1000) } } } });
  const rel = join('sessions', '2026', '12', '01', `rollout-2026-12-01T09-00-00-${sid}.jsonl`);
  const work = join(home, 'work');
  const file = { home: join(home, '.codex', rel), work: join(work, rel) };
  // Each write is dated like the lines it adds, as Codex writes them.
  const add = (which, lines, ms) => {
    fs.mkdirSync(join(file[which], '..'), { recursive: true });
    fs.appendFileSync(file[which], text(lines));
    fs.utimesSync(file[which], new Date(ms), new Date(ms));
  };
  add('home', [meta(sid, { creator_account_id: 'acct-home' }), count(T - 600000, 97)], T - 600000);
  write(join(work, 'sessions', '2026', '12', '01', 'rollout-2026-12-01T08-00-00-aaaaaaaa-2222-4333-8444-555555555555.jsonl'),
    [meta('aaaaaaaa-2222-4333-8444-555555555555', { creator_account_id: 'acct-work' }), count(T - 1200000, 5)]);
  const state = {};
  let copied = {};
  const read = async (from = state) => {
    const limits = [];
    await importCodex({ home, env: {}, state: from, copied, extra: [{ source: 'codex', path: work, label: 'work' }],
      commit: async (batch) => {
        Object.assign(from, batch.states);
        limits.push(...(batch.limits?.codex ?? []));
      } });
    return limits.map((limit) => [limit.account ?? null, limit.seat, limit.primary.used_percent]);
  };
  // The app notes each copy's byte range, as main.cjs does after the switch card copies a Codex session.
  const move = (from, to, ms) => {
    const result = copySession({ tool: 'codex', fromDir: from === 'home' ? join(home, '.codex') : work, toDir: to === 'home' ? join(home, '.codex') : work, sessionId: sid });
    assert.ok(result.bytes);
    copied = noteCopy(copied, result);
    fs.utimesSync(file[to], new Date(ms), new Date(ms));
  };
  return { T, count, add, read, move, home, work, copied: () => copied };
}

test('A Codex session copied to another folder does not bring its account\'s limit along', async (t) => {
  const { T, read, move } = await switched(t);
  // The default folder's reading carries its account id, so an added folder on that account is the same seat.
  assert.deepEqual((await read()).sort(), [[null, seat('acct-home'), 97], ['work', seat('acct-work'), 5]]);
  move('home', 'work', T);
  assert.deepEqual(await read(), []);
  // Read again from the start, as a new ledger does: the original keeps its own reading and the copy brings none.
  assert.deepEqual((await read({})).sort(), [[null, seat('acct-home'), 97], ['work', seat('acct-work'), 5]]);
});

test('After a Codex round trip each folder counts only the turns written in it', async (t) => {
  const { T, count, add, read, move } = await switched(t);
  await read();
  move('home', 'work', T);
  await read();
  // The account that uses the work folder now adds a turn there. The rollout names the other account, so the folder's own id is used.
  add('work', [count(T + 300000, 40)], T + 300000);
  assert.deepEqual(await read(), [['work', seat('codex-folder:work'), 40]]);
  move('work', 'home', T + 600000);
  assert.deepEqual(await read(), []);
  add('home', [count(T + 900000, 60)], T + 900000);
  // The default folder's own rollout keeps its account id. Read again from the start, every folder gives only its own turns.
  assert.deepEqual(await read(), [[null, seat('acct-home'), 60]]);
  assert.deepEqual((await read({})).sort(), [[null, seat('acct-home'), 60], ['work', seat('codex-folder:work'), 40], ['work', seat('acct-work'), 5]]);
});

test('The worker gets the noted Codex copy ranges', async (t) => {
  const { T, move, home, work, copied } = await switched(t);
  move('home', 'work', T);
  const { runImport } = require('../desktop/importers/host.cjs');
  const limits = [];
  await runImport({ home, env: {}, platform: process.platform, state: {}, copied: copied(),
    extraRoots: [{ source: 'codex', path: work, label: 'work' }], onBatch: (batch) => limits.push(...[batch.limits?.codex ?? []].flat()) });
  assert.deepEqual(limits.map((limit) => [limit.account ?? null, limit.seat, limit.primary.used_percent]).sort(),
    [[null, seat('acct-home'), 97], ['work', seat('acct-work'), 5]]);
});

test('A Codex copy stays a copy whichever file was written last', async (t) => {
  const { T, count, add, read, move } = await switched(t);
  await read();
  move('home', 'work', T);
  // The original gets a newer turn after the copy, so the copy now has the older file time.
  add('home', [count(T + 300000, 98)], T + 300000);
  assert.deepEqual(await read(), [[null, seat('acct-home'), 98]]);
  // A fresh read keeps the original's id and drops the inherited reading from the copy.
  assert.deepEqual((await read({})).sort(), [[null, seat('acct-home'), 98], ['work', seat('acct-work'), 5]]);
});
