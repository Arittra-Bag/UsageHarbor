'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { createImporter } = require('../desktop/importers/index.cjs');
const { scanLines, HEAD } = require('../desktop/importers/jsonl.cjs');
const { runImport } = require('../desktop/importers/host.cjs');

// Every fixture below is synthetic.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-import-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

function write(file, lines) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line)) + '\n').join(''));
}

async function run(home, state = {}, commit) {
  const batches = [];
  const importer = createImporter({
    home, env: {}, platform: process.platform, state,
    commit: commit || (async (batch) => {
      batches.push(batch);
      Object.assign(state, batch.states);
    }),
  });
  const summary = await importer.runOnce();
  return { summary, batches, rows: batches.flatMap((batch) => batch.rows), state };
}

function claudeLine(id, fields = {}) {
  return {
    parentUuid: 'fixture-parent', isSidechain: false,
    message: {
      model: 'fixture-claude', id, type: 'message', role: 'assistant', content: [],
      usage: {
        input_tokens: 10, cache_creation_input_tokens: 30, cache_read_input_tokens: 200, output_tokens: 7,
        output_tokens_details: { thinking_tokens: 3 }, cache_creation: { ephemeral_1h_input_tokens: 20, ephemeral_5m_input_tokens: 10 },
        service_tier: 'standard', speed: 'fast', inference_geo: 'us',
      },
      ...fields.message,
    },
    requestId: 'req_fixture', type: 'assistant', uuid: 'fixture-uuid', timestamp: '2026-11-30T10:00:00.000Z',
    cwd: '/fixture/projects/harbor', sessionId: 'fixture-session', gitBranch: 'main', entrypoint: 'cli',
    ...fields.line,
  };
}

const claudeFile = (home, name = 'session.jsonl') => join(home, '.claude', 'projects', 'fixture-project', name);

test('Claude Code lines dedupe by message id, skip synthetic messages and map usage', async (t) => {
  const home = tempHome(t);
  write(claudeFile(home), [
    { type: 'user', message: { role: 'user', content: 'fixture' }, timestamp: '2026-11-30T09:59:00.000Z' },
    claudeLine('msg_fixture1'),
    claudeLine('msg_fixture1'),
    claudeLine('msg_fixture_synthetic', { message: { model: '<synthetic>' } }),
    'not json {"role":"assistant"',
  ]);
  write(join(home, '.claude', 'projects', 'fixture-project', 'session', 'subagents', 'agent.jsonl'), [claudeLine('msg_fixture2')]);
  const { summary, rows } = await run(home);
  assert.deepEqual(rows.map((row) => row.extId), ['msg_fixture1', 'msg_fixture2']);
  assert.deepEqual(rows[0], {
    source: 'claude-code', extId: 'msg_fixture1', at: '2026-11-30T10:00:00.000Z', provider: 'anthropic', model: 'fixture-claude',
    client: 'Claude Code', project: 'harbor', branch: 'main', session: 'fixture-session', endpoint: 'claude-code', status: 200,
    milliseconds: null, input: 240, cached: 200, cacheWrite: 30, cacheWrite1h: 20, output: 7, reasoning: 3, speed: 'fast', geo: 'us',
    keyHint: null, knownCost: null,
  });
  const claude = summary.sources.find((source) => source.id === 'claude-code');
  assert.equal(claude.found, true);
  assert.equal(claude.files, 2);
  assert.equal(claude.rows, 2);
  assert.equal(claude.skipped, 1);
  assert.equal(claude.lastAt, '2026-11-30T10:00:00.000Z');
});

const at = (minute) => `2026-11-30T10:${String(minute).padStart(2, '0')}:00.000Z`;
const meta = (id, extra = {}) => ({ timestamp: at(0), type: 'session_meta', payload: { id, cwd: '/fixture/work/codex-app', model_provider: 'openai', cli_version: '0.0.0', ...extra } });
const turn = (minute, model = 'fixture-gpt') => ({ timestamp: at(minute), type: 'turn_context', payload: { turn_id: 'fixture-turn', cwd: '/fixture/work/codex-app', model } });
const usage = (input, cached, output, reasoning = 0) => ({
  input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output,
  reasoning_output_tokens: reasoning, total_tokens: input + output,
});
const record = (minute, id, u) => ({ timestamp: at(minute), ordinal: minute, type: 'token_usage_record', payload: { response_id: id, usage: u, turn_token_usage: u, thread_token_usage: u } });
const tokenCount = (minute, total, limits) => ({
  timestamp: at(minute), type: 'event_msg',
  payload: { type: 'token_count', info: total && { total_token_usage: total, last_token_usage: total }, rate_limits: limits },
});
const limit = (used) => ({ primary: { used_percent: used, window_minutes: 300, resets_at: 1796000000 }, secondary: null, plan_type: 'fixture' });
const codexFile = (home, name) => join(home, '.codex', 'sessions', '2026', '11', '30', name);

test('Codex token_usage_record files use records and keep the newest rate limits', async (t) => {
  const home = tempHome(t);
  write(codexFile(home, 'rollout-new.jsonl'), [
    meta('fixture-thread'),
    { timestamp: at(1), type: 'response_item', payload: { type: 'message', content: 'x'.repeat(1000) } },
    turn(1),
    record(2, 'resp_fixture1', usage(1000, 600, 50, 20)),
    tokenCount(2, usage(1000, 600, 50, 20), limit(10)),
    record(3, 'resp_fixture2', usage(1200, 1000, 30)),
    tokenCount(3, usage(2200, 1600, 80, 20), limit(12)),
  ]);
  const { rows, batches } = await run(home);
  assert.deepEqual(rows.map((row) => row.extId), ['resp_fixture1', 'resp_fixture2']);
  assert.deepEqual({ ...rows[0] }, {
    source: 'codex', extId: 'resp_fixture1', at: at(2), provider: 'openai', model: 'fixture-gpt', client: 'Codex', project: 'codex-app',
    branch: null, session: 'fixture-thread', endpoint: 'codex', status: 200, milliseconds: null, input: 1000, cached: 600, cacheWrite: 0,
    cacheWrite1h: 0, output: 50, reasoning: 20, speed: null, geo: null, keyHint: null, knownCost: null,
  });
  const limits = batches.map((batch) => batch.limits).filter(Boolean);
  assert.equal(limits.length, 1);
  assert.deepEqual(limits[0].codex, { at: at(3), primary: limit(12).primary, secondary: null, plan: 'fixture' });
});

test('Codex token_count files count increases, ignore repeats and inherited totals, and switch to records', async (t) => {
  const home = tempHome(t);
  write(codexFile(home, 'rollout-old.jsonl'), [
    meta('fixture-old'),
    // A resumed or forked thread opens with its parent's totals before its first turn.
    tokenCount(0, usage(5000, 0, 500)),
    turn(1),
    tokenCount(1, null, limit(1)),
    tokenCount(2, usage(6000, 400, 600, 10)),
    tokenCount(2, usage(6000, 400, 600, 10)),
    tokenCount(3, usage(6500, 800, 650, 10)),
    // The CLI was upgraded mid-session: records take over and later token_count lines are ignored.
    record(4, 'resp_fixture_after', usage(700, 500, 70)),
    tokenCount(4, usage(7200, 1300, 720, 10)),
  ]);
  const { rows } = await run(home);
  assert.deepEqual(rows.map((row) => row.extId), ['codex:fixture-old:6600', 'codex:fixture-old:7150', 'resp_fixture_after']);
  assert.deepEqual([rows[0].input, rows[0].cached, rows[0].output, rows[0].reasoning], [1000, 400, 100, 10]);
  assert.deepEqual([rows[1].input, rows[1].cached, rows[1].output, rows[1].reasoning], [500, 400, 50, 0]);
});

test('Codex archived and live copies of a session produce the same ids, and .jsonl.zst is read', async (t) => {
  const home = tempHome(t);
  const lines = [meta('fixture-moved'), turn(1), record(2, 'resp_fixture_moved', usage(10, 0, 1))];
  write(codexFile(home, 'rollout-moved.jsonl'), lines);
  write(join(home, '.codex', 'archived_sessions', 'rollout-moved.jsonl'), lines);
  const zipped = typeof zlib.zstdCompressSync === 'function';
  if (zipped) {
    const text = [meta('fixture-zipped'), turn(1), record(2, 'resp_fixture_zipped', usage(10, 0, 1))].map((line) => JSON.stringify(line) + '\n').join('');
    fs.writeFileSync(codexFile(home, 'rollout-zipped.jsonl.zst'), zlib.zstdCompressSync(Buffer.from(text)));
  }
  const first = await run(home);
  assert.deepEqual(first.rows.map((row) => row.extId).sort(),
    ['resp_fixture_moved', 'resp_fixture_moved', ...(zipped ? ['resp_fixture_zipped'] : [])]);
  const again = await run(home, first.state);
  assert.equal(again.rows.length, 0);
});

test('offsets stop at the last newline and a truncated file starts again', async (t) => {
  const home = tempHome(t);
  const file = claudeFile(home);
  const one = JSON.stringify(claudeLine('msg_fixture1')) + '\n';
  const two = JSON.stringify(claudeLine('msg_fixture2'));
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, one + two.slice(0, 40));
  const first = await run(home);
  assert.deepEqual(first.rows.map((row) => row.extId), ['msg_fixture1']);
  assert.equal(first.state[`claude:${file}`].offset, Buffer.byteLength(one));
  fs.appendFileSync(file, two.slice(40) + '\n');
  const second = await run(home, first.state);
  assert.deepEqual(second.rows.map((row) => row.extId), ['msg_fixture2']);
  const unchanged = await run(home, second.state);
  assert.equal(unchanged.batches.length, 0);
  fs.writeFileSync(file, JSON.stringify(claudeLine('msg_fixture3')) + '\n');
  const truncated = await run(home, unchanged.state);
  assert.deepEqual(truncated.rows.map((row) => row.extId), ['msg_fixture3']);
});

test('a huge uninteresting line is skipped without being buffered', async () => {
  const chunk = Buffer.alloc(1024 * 1024, 'x');
  const lines = [];
  const before = process.memoryUsage().arrayBuffers;
  let peak = 0;
  async function* chunks() {
    yield Buffer.from('{"timestamp":"t","type":"response_item","payload":"');
    // 200 MB of one line, more than the cap for wanted lines, from one reused buffer.
    for (let i = 0; i < 200; i++) {
      peak = Math.max(peak, process.memoryUsage().arrayBuffers - before);
      yield chunk;
    }
    yield Buffer.from('"}\n{"timestamp":"t","type":"token_usage_record","payload":{}}\n');
  }
  const wants = (head) => head.includes('token_usage_record');
  const result = await scanLines(chunks(), 0, wants, (text, end) => lines.push([text, end]));
  assert.equal(result.tooLong, 0);
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0][0]).type, 'token_usage_record');
  assert.equal(lines[0][1], result.end);
  assert.ok(peak < 32 * 1024 * 1024, `buffered ${peak} bytes`);
  // A wanted line split across chunks inside its first 300 bytes still arrives whole.
  const split = JSON.stringify({ type: 'token_usage_record', pad: 'y'.repeat(HEAD * 2) });
  const parts = [];
  await scanLines((async function* () { for (const c of split + '\n') yield Buffer.from(c); })(), 0, wants, (text) => parts.push(text));
  assert.deepEqual(parts, [split]);
});

test('commit is awaited before reading on and offsets never run ahead of rows', async (t) => {
  const home = tempHome(t);
  const file = claudeFile(home);
  const lines = Array.from({ length: 4500 }, (_, i) => JSON.stringify(claudeLine(`msg_fixture${i}`)) + '\n');
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, lines.join(''));
  let busy = false;
  const batches = [];
  const { summary } = await run(home, {}, async (batch) => {
    assert.equal(busy, false, 'commit called while the previous one was pending');
    busy = true;
    await new Promise((resolve) => setTimeout(resolve, 20));
    batches.push(batch);
    busy = false;
  });
  assert.deepEqual(batches.map((batch) => batch.rows.length), [2000, 2000, 500]);
  const offsets = batches.map((batch) => batch.states[`claude:${file}`]);
  const big = fs.statSync(file, { bigint: true });
  assert.deepEqual(offsets[0], { size: null, mtimeMs: null, offset: Buffer.byteLength(lines.slice(0, 2000).join('')), ctx: {},
    identity: `${big.dev}:${big.ino}` });
  assert.equal(offsets[2].offset, fs.statSync(file).size);
  assert.equal(offsets[2].size, fs.statSync(file).size);
  assert.equal(summary.sources[0].rows, 4500);
  // A failed commit stops the run before anything else is read or saved.
  let calls = 0;
  await assert.rejects(run(home, {}, async () => {
    calls++;
    throw new Error('disk full');
  }), /disk full/);
  assert.equal(calls, 1);
});

function openCodeDb(home) {
  const dir = join(home, '.local', 'share', 'opencode');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'opencode.db'));
  db.exec(`CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);`);
  return db;
}

const tokens = { total: 1385, input: 100, output: 20, reasoning: 15, cache: { read: 1000, write: 250 } };
const legacy = (completed, extra = {}) => JSON.stringify({
  role: 'assistant', modelID: 'fixture-model', providerID: 'fixture-provider', tokens, cost: 0.5,
  time: { created: 1796000000000, ...(completed ? { completed: 1796000002000 } : {}) }, path: { cwd: '/fixture/oc-project', root: '/' }, ...extra,
});

test('OpenCode reads both tables read only, skips unfinished messages and resumes from its watermark', async (t) => {
  const home = tempHome(t);
  const db = openCodeDb(home);
  const insert = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)');
  insert.run('msg_a', 'ses_fixture', 1, 10, legacy(true));
  insert.run('msg_b', 'ses_fixture', 2, 11, legacy(false));
  insert.run('msg_c', 'ses_fixture', 3, 12, JSON.stringify({ role: 'user', time: { created: 1 } }));
  insert.run('msg_d', 'ses_fixture', 4, 13, legacy(true, { cost: 0 }));
  db.prepare('INSERT INTO session_v2 VALUES (?, ?)').run('ses_new', '/fixture/oc-new');
  db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run('msg_e', 'ses_new', 'assistant', 1, 5, 14, JSON.stringify({
    model: { providerID: 'openai', id: 'fixture-gpt' }, tokens, cost: 0.1, time: { created: 1796000000000, completed: 1796000001000 },
  }));
  db.close();
  const file = join(home, '.local', 'share', 'opencode', 'opencode.db');
  fs.chmodSync(file, 0o444);
  const bytes = fs.readFileSync(file);
  const first = await run(home);
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.deepEqual(first.rows.map((row) => row.extId), ['opencode:msg_a', 'opencode:msg_d', 'opencode:msg_e']);
  const [a, d, e] = first.rows;
  assert.deepEqual({ ...a }, {
    source: 'opencode', extId: 'opencode:msg_a', at: new Date(1796000000000).toISOString(), provider: 'fixture-provider',
    model: 'fixture-model', client: 'OpenCode', project: 'oc-project', branch: null, session: 'ses_fixture', endpoint: 'opencode',
    status: 200, milliseconds: 2000, input: 1350, cached: 1000, cacheWrite: 250, cacheWrite1h: 0, output: 35, reasoning: 15,
    speed: null, geo: null, keyHint: null, knownCost: 0.5,
  });
  assert.equal(d.knownCost, null);
  assert.deepEqual([e.provider, e.model, e.project], ['openai', 'fixture-gpt', 'oc-new']);
  assert.deepEqual(first.state[`opencode:${file}:message`], { time: 13, id: 'msg_d' });

  const quiet = await run(home, first.state);
  assert.equal(quiet.rows.length, 0);
  fs.chmodSync(file, 0o644);
  const writer = new DatabaseSync(file);
  writer.prepare('UPDATE message SET time_updated = 20, data = ? WHERE id = ?').run(legacy(true), 'msg_b');
  writer.close();
  const later = await run(home, quiet.state);
  assert.deepEqual(later.rows.map((row) => row.extId), ['opencode:msg_b']);
});

test('runImport runs the importers in a worker and acks each stored batch', async (t) => {
  const home = tempHome(t);
  write(claudeFile(home), [claudeLine('msg_fixture1'), claudeLine('msg_fixture2')]);
  const stored = [];
  const progress = [];
  const options = { home, env: {}, platform: process.platform, state: {}, onBatch: (batch) => stored.push(batch), onProgress: (p) => progress.push(p) };
  const running = runImport(options);
  assert.equal(runImport(options), running);
  const summary = await running;
  assert.deepEqual(stored.flatMap((batch) => batch.rows).map((row) => row.extId), ['msg_fixture1', 'msg_fixture2']);
  assert.equal(summary.sources.find((source) => source.id === 'claude-code').rows, 2);
  assert.ok(progress.some((p) => p.source === 'claude-code'));
  await assert.rejects(runImport({ ...options, onBatch: () => { throw new Error('store failed'); } }), /store failed/);
});

test('a source turned off is skipped and reported as disabled', async (t) => {
  const home = tempHome(t);
  write(claudeFile(home), [claudeLine('msg_fixture_off')]);
  const rows = [];
  const importer = createImporter({
    home, env: {}, platform: process.platform, enabled: { 'claude-code': false },
    commit: async (batch) => { rows.push(...batch.rows); },
  });
  const { sources } = await importer.runOnce();
  assert.equal(rows.length, 0);
  assert.deepEqual(sources.find((source) => source.id === 'claude-code'), {
    id: 'claude-code', name: 'Claude Code', found: false, disabled: true, roots: [], files: 0, rows: 0, bytes: 0,
    lastAt: null, error: null, skipped: 0,
  });
});

test('each source summary lists the read position keys it saw', async (t) => {
  const home = tempHome(t);
  write(claudeFile(home), [claudeLine('msg_fixture_keys')]);
  write(codexFile(home, 'rollout-keys.jsonl'), [meta('fixture-keys')]);
  openCodeDb(home).close();
  const importer = createImporter({ home, env: {}, platform: process.platform, commit: async () => {} });
  const { sources } = await importer.runOnce();
  const keys = Object.fromEntries(sources.map((source) => [source.id, source.keys]));
  assert.deepEqual(keys, { 'claude-code': [`claude:${claudeFile(home)}`], codex: [`codex:${codexFile(home, 'rollout-keys.jsonl')}`],
    opencode: ['message', 'session_message'].map((table) => `opencode:${join(home, '.local', 'share', 'opencode', 'opencode.db')}:${table}`) });
});

test('a log file replaced at the same path is read again from the start', async (t) => {
  const home = tempHome(t);
  const file = claudeFile(home);
  write(file, [claudeLine('msg_fixture_old_a'), claudeLine('msg_fixture_old_b')]);
  const first = await run(home);
  assert.equal(first.rows.length, 2);
  // A new file with a new inode and at least as many bytes must not resume at the old offset.
  const next = file + '.next';
  write(next, [claudeLine('msg_fixture_new_a'), claudeLine('msg_fixture_new_b'), claudeLine('msg_fixture_new_c')]);
  fs.renameSync(next, file);
  const second = await run(home, first.state);
  assert.deepEqual(second.rows.map((row) => row.extId), ['msg_fixture_new_a', 'msg_fixture_new_b', 'msg_fixture_new_c']);
});

test('OpenCode reads a large history in pages and keeps one cursor per database file', async (t) => {
  const home = tempHome(t);
  const db = openCodeDb(home);
  const add = db.prepare('INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)');
  for (let i = 0; i < 2050; i++) add.run(`msg_page_${String(i).padStart(5, '0')}`, 'ses_fixture', i, i, legacy(true));
  db.close();
  const sizes = [];
  const state = {};
  const importer = createImporter({ home, env: {}, platform: process.platform, state,
    commit: async (batch) => { sizes.push(batch.rows.length); Object.assign(state, batch.states); } });
  await importer.runOnce();
  assert.deepEqual(sizes, [2000, 50]);
  const file = join(home, '.local', 'share', 'opencode', 'opencode.db');
  assert.deepEqual(state[`opencode:${file}:message`], { time: 2049, id: 'msg_page_02049' });
  assert.equal(Object.keys(state).some((key) => key === 'opencode:message'), false);
});

test('a saved read position without a file identity is not trusted', async (t) => {
  const home = tempHome(t);
  const file = claudeFile(home);
  write(file, [claudeLine('msg_fixture_legacy_a'), claudeLine('msg_fixture_legacy_b')]);
  const stat = fs.statSync(file);
  const key = `claude:${file}`;
  // A position saved without an identity, as an early build wrote it, for this exact size and time.
  const state = { [key]: { size: stat.size, mtimeMs: stat.mtimeMs, offset: stat.size, ctx: {} } };
  const again = await run(home, state);
  assert.deepEqual(again.rows.map((row) => row.extId), ['msg_fixture_legacy_a', 'msg_fixture_legacy_b']);
  assert.ok(again.state[key].identity);
  const quiet = await run(home, again.state);
  assert.equal(quiet.rows.length, 0);
});
