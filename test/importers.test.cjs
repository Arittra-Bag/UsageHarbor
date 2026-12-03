'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { createHash } = require('node:crypto');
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

async function run(home, state = {}, commit, options = {}) {
  const batches = [];
  const importer = createImporter({
    home, env: {}, platform: process.platform, state, ...options,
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
    keyHint: null, knownCost: null, agent: 'main', via: 'cli', account: null,
  });
  assert.equal(rows[1].agent, 'subagent');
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
    cacheWrite1h: 0, output: 50, reasoning: 20, speed: null, geo: null, keyHint: null, knownCost: null, agent: null, account: null,
  });
  const limits = batches.map((batch) => batch.limits).filter(Boolean);
  assert.equal(limits.length, 1);
  assert.deepEqual(limits[0].codex, [{ at: at(3), primary: limit(12).primary, secondary: null, plan: 'fixture' }]);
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
  const first = Buffer.byteLength(lines.slice(0, 2000).join(''));
  assert.deepEqual(offsets[0], { size: null, mtimeMs: null, offset: first, ctx: {},
    tail: createHash('sha256').update(fs.readFileSync(file).subarray(first - 1024, first)).digest('base64'),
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
    speed: null, geo: null, keyHint: null, knownCost: 0.5, agent: null, account: null,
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
  const none = Object.fromEntries(require('../desktop/sources.cjs').SOURCES.map((source) => [source.id, []]));
  assert.deepEqual(keys, { ...none, 'claude-code': [`claude:${claudeFile(home)}`], codex: [`codex:${codexFile(home, 'rollout-keys.jsonl')}`],
    opencode: ['message', 'session_message:2'].map((table) => `opencode:${join(home, '.local', 'share', 'opencode', 'opencode.db')}:${table}`) });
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

test('a log rewritten in place with the same identity and more bytes is read again from the start', async (t) => {
  const home = tempHome(t);
  const file = claudeFile(home);
  write(file, [claudeLine('msg_fixture_old_a'), claudeLine('msg_fixture_old_b')]);
  const first = await run(home);
  const inode = fs.statSync(file).ino;
  // A remote mirror copy keeps its inode when the tool on the server rewrites the log.
  write(file, [claudeLine('msg_fixture_new_a'), claudeLine('msg_fixture_new_b'), claudeLine('msg_fixture_new_c')]);
  assert.equal(fs.statSync(file).ino, inode);
  const second = await run(home, first.state);
  assert.deepEqual(second.rows.map((row) => row.extId), ['msg_fixture_new_a', 'msg_fixture_new_b', 'msg_fixture_new_c']);
  assert.equal(second.summary.sources[0].skipped, 0);
  fs.appendFileSync(file, JSON.stringify(claudeLine('msg_fixture_new_d')) + '\n');
  const third = await run(home, second.state);
  assert.deepEqual(third.rows.map((row) => row.extId), ['msg_fixture_new_d']);
});

test('a log rewritten while a batch is stored is read again, not resumed past the new bytes', async (t) => {
  const home = tempHome(t);
  const file = claudeFile(home);
  const ids = (prefix) => Array.from({ length: 2001 }, (_, i) => `msg_fixture_${prefix}_${String(i).padStart(4, '0')}`);
  write(file, ids('old').map((id) => claudeLine(id)));
  const state = {};
  let rewritten = false;
  // The first batch is stored after the whole file was read into memory, and the server rewrites the log meanwhile.
  await run(home, state, async (batch) => {
    Object.assign(state, batch.states);
    if (!rewritten) {
      rewritten = true;
      write(file, ids('new').map((id) => claudeLine(id)));
    }
  });
  const second = await run(home, state);
  assert.equal(second.rows.length, 2001);
  assert.equal(second.rows[0].extId, 'msg_fixture_new_0000');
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

test('Anthropic CLI rows are tagged subagent from isSidechain or a subagents folder', async (t) => {
  const home = tempHome(t);
  write(claudeFile(home), [claudeLine('msg_fixture_main'), claudeLine('msg_fixture_side', { line: { isSidechain: true } })]);
  write(join(home, '.claude', 'projects', 'fixture-project', 'fixture-session', 'subagents', 'agent-a.jsonl'), [claudeLine('msg_fixture_sub')]);
  const { rows } = await run(home);
  assert.deepEqual(Object.fromEntries(rows.map((row) => [row.extId, row.agent])),
    { msg_fixture_main: 'main', msg_fixture_side: 'subagent', msg_fixture_sub: 'subagent' });
});

const geminiTokens = { input: 1000, output: 40, cached: 600, thoughts: 10, tool: 5, total: 1055 };
const geminiMessage = (id, extra = {}) => ({ id, timestamp: at(5), type: 'gemini', content: 'fixture', model: 'fixture-gemini', tokens: geminiTokens, ...extra });
const geminiChats = (home) => join(home, '.gemini', 'tmp', 'fixture-app', 'chats');

test('Gemini CLI reads whole session files and incremental jsonl chats, deduped by message id', async (t) => {
  const home = tempHome(t);
  fs.mkdirSync(geminiChats(home), { recursive: true });
  fs.writeFileSync(join(geminiChats(home), 'session-fixture-a.json'), JSON.stringify({
    sessionId: 'fixture-gem-a', projectHash: 'f'.repeat(64), startTime: at(0), lastUpdated: at(6),
    messages: [{ id: 'u1', timestamp: at(4), type: 'user', content: 'fixture' }, geminiMessage('g1'), geminiMessage('g-bad', { timestamp: 'never' })],
  }));
  const file = join(geminiChats(home), 'session-fixture-b.jsonl');
  write(file, [
    { sessionId: 'fixture-gem-b', projectHash: 'f'.repeat(64), startTime: at(0) },
    geminiMessage('g2', { tokens: undefined }),
    geminiMessage('g2'),
    { $set: { messages: [geminiMessage('g2')] } },
    'not json',
  ]);
  const first = await run(home);
  assert.deepEqual(first.rows.map((row) => row.extId), ['gemini:fixture-gem-a:g1', 'gemini:fixture-gem-b:g2']);
  assert.deepEqual({ ...first.rows[0] }, {
    source: 'gemini', extId: 'gemini:fixture-gem-a:g1', at: at(5), provider: 'google', model: 'fixture-gemini', client: 'Gemini CLI',
    project: 'fixture-app', branch: null, session: 'fixture-gem-a', endpoint: 'gemini', status: 200, milliseconds: null, input: 1005,
    cached: 600, cacheWrite: 0, cacheWrite1h: 0, output: 50, reasoning: 10, speed: null, geo: null, keyHint: null, knownCost: null,
    agent: null, account: null,
  });
  assert.equal(first.summary.sources.find((source) => source.id === 'gemini').skipped, 2);
  fs.appendFileSync(file, JSON.stringify(geminiMessage('g3')) + '\n');
  const second = await run(home, first.state);
  assert.deepEqual(second.rows.map((row) => row.extId), ['gemini:fixture-gem-b:g3']);
});

const copilotEvent = (type, minute, data) => ({ type, data, id: `fixture-event-${type}-${minute}`, timestamp: at(minute), parentId: null });
const quota = (remaining, used) => ({
  chat: { isUnlimitedEntitlement: true, entitlementRequests: 0, usedRequests: 0, remainingPercentage: 100, resetDate: '2026-12-01T00:00:00Z' },
  premium_interactions: { isUnlimitedEntitlement: false, entitlementRequests: 300, usedRequests: used, usageAllowedWithExhaustedQuota: true,
    overage: 0, remainingPercentage: remaining, resetDate: '2026-12-01T00:00:00Z' },
});
const usageRecord = (minute, id, initiator) => copilotEvent('session.usage_record', minute, { usage: {
  model: 'fixture-gpt', provider: { id: 'copilot', kind: 'copilot', label: 'fixture' }, inputTokens: 1000, outputTokens: 50,
  cacheReadTokens: 700, cacheWriteTokens: 200, reasoningTokens: 20, cost: 1, duration: 1500, initiator,
  interactionType: initiator === 'sub-agent' ? 'conversation-subagent' : 'conversation-agent', serviceRequestId: id,
  copilotUsage: { totalNanoAiu: 2e8 },
} });
const modelCall = (minute, id, remaining, used) => copilotEvent('model.model_call_success', minute, {
  kind: 'model_call_success', modelCallDurationMs: 300, requestId: `${id}-req`, serviceRequestId: id,
  modelCall: { model: 'fixture-nano', initiator: 'agent' },
  responseChunk: { usage: { prompt_tokens: 500, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 100 }, completion_tokens_details: { reasoning_tokens: 8 } } },
  quotaSnapshots: quota(remaining, used), copilotUsage: { total_nano_aiu: 0 },
});
const copilotDir = (home, session) => join(home, '.copilot', 'session-state', session);

test('Copilot CLI emits one row per model call and commits the newest premium request snapshot', async (t) => {
  const home = tempHome(t);
  const file = join(copilotDir(home, 'fixture-session-dir'), 'events.jsonl');
  write(file, [
    copilotEvent('session.start', 0, { sessionId: 'fixture-copilot', context: { cwd: '/fixture/work/copilot-app' }, selectedModel: 'fixture-gpt' }),
    copilotEvent('session.model_change', 1, { newModel: 'fixture-gpt' }),
    copilotEvent('user.message', 1, { content: 'fixture' }),
    usageRecord(2, 'svc-fixture-1', 'user'),
    usageRecord(3, 'svc-fixture-2', 'sub-agent'),
    usageRecord(3, 'svc-fixture-2', 'sub-agent'),
    modelCall(4, 'svc-fixture-3', 81.1, 57),
    modelCall(2, 'svc-fixture-4', 90, 30),
    '{"type":"session.usage_record","data":',
  ]);
  const { rows, batches, state, summary } = await run(home);
  assert.deepEqual(rows.map((row) => row.extId), ['copilot:svc-fixture-1', 'copilot:svc-fixture-2', 'copilot:svc-fixture-2', 'copilot:svc-fixture-3', 'copilot:svc-fixture-4']);
  assert.deepEqual({ ...rows[0] }, {
    source: 'copilot', provider: 'copilot', client: 'Copilot CLI', project: 'copilot-app', branch: null, session: 'fixture-copilot',
    endpoint: 'copilot', status: 200, cacheWrite1h: 0, speed: null, geo: null, keyHint: null, extId: 'copilot:svc-fixture-1', at: at(2),
    model: 'fixture-gpt', milliseconds: 1500, input: 1000, cached: 700, cacheWrite: 200, output: 50, reasoning: 20, knownCost: 0.002,
    agent: 'main', account: null,
  });
  assert.equal(rows[1].agent, 'subagent');
  assert.deepEqual([rows[3].model, rows[3].input, rows[3].cached, rows[3].output, rows[3].reasoning, rows[3].knownCost], ['fixture-nano', 500, 100, 30, 8, null]);
  // The cut-off line is skipped without failing the file.
  assert.equal(summary.sources.find((source) => source.id === 'copilot').skipped, 1);
  const limits = batches.map((batch) => batch.limits).filter(Boolean);
  assert.equal(limits.length, 1);
  assert.deepEqual(limits[0], { copilot: { at: at(4), plan: null, windows: [{
    name: 'premium requests', usedPercent: 18.9, used: 57, entitlement: 300, resetsAt: '2026-12-01T00:00:00.000Z', unlimited: false,
  }] } });
  // A line still being written is left for the next run, which reads on from the saved offset.
  const next = JSON.stringify(usageRecord(5, 'svc-fixture-5', 'agent'));
  fs.appendFileSync(file, next.slice(0, 50));
  assert.equal((await run(home, state)).rows.length, 0);
  fs.appendFileSync(file, next.slice(50) + '\n');
  const later = await run(home, state);
  assert.deepEqual(later.rows.map((row) => row.extId), ['copilot:svc-fixture-5']);
  assert.equal(later.summary.sources.find((source) => source.id === 'copilot').skipped, 0);
});

test('Copilot CLI session store adds only sessions without an events file, read only', async (t) => {
  const home = tempHome(t);
  write(join(copilotDir(home, 'fixture-with-file'), 'events.jsonl'), [usageRecord(1, 'svc-fixture-file', 'user')]);
  const file = join(home, '.copilot', 'session-store.db');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT);
    CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, agent_id TEXT, model TEXT NOT NULL,
      copilot_usage_model TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
      reasoning_tokens INTEGER, total_nano_aiu INTEGER, duration_ms INTEGER, initiator TEXT, created_at TEXT)`);
  db.prepare('INSERT INTO sessions VALUES (?, ?)').run('fixture-db-only', '/fixture/work/store-app');
  const add = db.prepare(`INSERT INTO assistant_usage_events (session_id, agent_id, model, input_tokens, output_tokens, cache_read_tokens,
    cache_write_tokens, reasoning_tokens, total_nano_aiu, duration_ms, initiator, created_at) VALUES (?, ?, 'fixture-gpt', 900, 40, 500, 100, 5, 1e8, 800, ?, ?)`);
  add.run('fixture-with-file', null, 'user', at(1));
  add.run('fixture-db-only', null, 'user', at(2));
  add.run('fixture-db-only', 'fixture-agent', 'sub-agent', at(3));
  db.close();
  const bytes = fs.readFileSync(file);
  const first = await run(home);
  // The database is a root of its own, so the app watches it.
  assert.ok(first.summary.sources.find((source) => source.id === 'copilot').roots.includes(file));
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.deepEqual(first.rows.map((row) => [row.extId, row.project, row.agent, row.input, row.knownCost]), [
    ['copilot:svc-fixture-file', null, 'main', 1000, 0.002],
    ['copilot:store:fixture-db-only:2', 'store-app', 'main', 900, 0.001],
    ['copilot:store:fixture-db-only:3', 'store-app', 'subagent', 900, 0.001],
  ]);
  const again = await run(home, first.state);
  assert.equal(again.rows.length, 0);
  // A replaced database numbers its rows from 1 again, which the old cursor would have skipped.
  fs.rmSync(file);
  const fresh = new DatabaseSync(file);
  fresh.exec(`CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, agent_id TEXT,
    model TEXT NOT NULL, input_tokens INTEGER, output_tokens INTEGER, initiator TEXT, created_at TEXT)`);
  fresh.prepare(`INSERT INTO assistant_usage_events (session_id, model, input_tokens, output_tokens, initiator, created_at)
    VALUES ('fixture-db-new', 'fixture-gpt', 300, 20, 'user', ?)`).run(at(4));
  fresh.close();
  const replaced = await run(home, again.state);
  assert.deepEqual(replaced.rows.map((row) => row.extId), ['copilot:store:fixture-db-new:1']);
  assert.equal((await run(home, replaced.state)).rows.length, 0);
});

test('Copilot CLI session store saves a cursor reset at once when its table is emptied', async (t) => {
  const home = tempHome(t);
  const file = join(home, '.copilot', 'session-store.db');
  fs.mkdirSync(join(file, '..'), { recursive: true });
  const store = (fn) => {
    const db = new DatabaseSync(file);
    try { fn(db); } finally { db.close(); }
  };
  const add = (db, session, minutes) => {
    const insert = db.prepare(`INSERT INTO assistant_usage_events (session_id, model, input_tokens, output_tokens, initiator, created_at)
      VALUES (?, 'fixture-gpt', 100, 10, 'user', ?)`);
    for (const minute of minutes) insert.run(session, at(minute));
  };
  // Without AUTOINCREMENT an emptied table numbers its rows from 1 again.
  store((db) => {
    db.exec(`CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, agent_id TEXT, model TEXT NOT NULL,
      input_tokens INTEGER, output_tokens INTEGER, initiator TEXT, created_at TEXT)`);
    add(db, 'fixture-old', [1, 2, 3]);
  });
  const first = await run(home);
  assert.equal(first.rows.length, 3);
  store((db) => db.exec('DELETE FROM assistant_usage_events'));
  const emptied = await run(home, first.state);
  assert.equal(emptied.rows.length, 0);
  // More rows than the old cursor arrive before the next read, and none of them is skipped.
  store((db) => add(db, 'fixture-new', [4, 5, 6, 7]));
  const later = await run(home, emptied.state);
  assert.deepEqual(later.rows.map((row) => row.extId), [1, 2, 3, 4].map((id) => `copilot:store:fixture-new:${id}`));
});

test('an added Codex folder offers its plan limits under its own seat, and Copilot CLI only from the default folder', async (t) => {
  const home = tempHome(t);
  write(codexFile(home, 'rollout-default.jsonl'), [meta('fixture-default'), tokenCount(2, null, limit(10))]);
  const codexWork = join(home, 'work-codex');
  write(join(codexWork, 'sessions', 'rollout-work.jsonl'), [meta('fixture-work', { creator_account_id: 'fixture-acct-work' }), tokenCount(3, null, limit(50))]);
  // A rollout with no account id goes under one id for its folder.
  const codexLab = join(home, 'lab-codex');
  write(join(codexLab, 'sessions', 'rollout-lab.jsonl'), [meta('fixture-lab'), tokenCount(4, null, limit(20))]);
  write(join(copilotDir(home, 'fixture-default'), 'events.jsonl'), [modelCall(2, 'svc-fixture-default', 80, 60)]);
  const copilotWork = join(home, 'work-copilot');
  write(join(copilotWork, '.copilot', 'session-state', 'fixture-work', 'events.jsonl'), [modelCall(3, 'svc-fixture-work', 10, 270)]);
  const extraRoots = [{ source: 'codex', path: codexWork, label: 'Work' }, { source: 'codex', path: codexLab, label: 'Lab' },
    { source: 'copilot', path: copilotWork, label: 'Work' }];
  const { rows, batches } = await run(home, {}, undefined, { extraRoots });
  // The added account's calls still count.
  assert.ok(rows.some((row) => row.extId === 'copilot:svc-fixture-work' && row.account === 'Work'));
  const limits = batches.map((batch) => batch.limits).filter(Boolean);
  const hash = (id) => require('node:crypto').createHash('sha256').update(id).digest('hex').slice(0, 16);
  // The default folder's reading stays seatless, as before. Each added folder's carries its seat and folder.
  assert.deepEqual(limits.flatMap((batch) => batch.codex ?? []).map((r) => [r.primary.used_percent, r.seat ?? null, r.isDefault ?? null, r.account ?? null])
    .sort((a, b) => a[0] - b[0]), [[10, null, null, null], [20, hash('codex-folder:Lab'), false, 'Lab'], [50, hash('fixture-acct-work'), false, 'Work']]);
  assert.equal(Object.assign({}, ...limits).copilot.windows[0].usedPercent, 20);
});

const apiReq = (ts, request, extra = {}) => ({ ts, type: 'say', say: 'api_req_started', text: JSON.stringify(request), ...extra });
const clineTask = (home, extension, task) => join(home, 'Library', 'Application Support', 'Code', 'User', 'globalStorage', extension, 'tasks', task);

test('Cline, Roo Code and Kilo Code tasks map tokens per extension and dedupe by task and time', async (t) => {
  // A folder above named like an Object property must not be taken for an extension.
  const home = join(tempHome(t), 'constructor');
  const old = Date.parse('2025-10-01T00:00:00Z');
  const fresh = Date.parse('2026-11-30T10:00:00Z');
  const tokens = { tokensIn: 1000, tokensOut: 50, cacheReads: 600, cacheWrites: 100, cost: 0.02 };
  const cline = join(clineTask(home, 'saoudrizwan.claude-dev', 'fixture-task-1'), 'ui_messages.json');
  fs.mkdirSync(join(cline, '..'), { recursive: true });
  fs.writeFileSync(cline, JSON.stringify([
    { ts: fresh - 1, type: 'say', say: 'text', text: 'fixture' },
    apiReq(fresh, tokens, { modelInfo: { providerId: 'anthropic', modelId: 'fixture-claude' } }),
    apiReq(fresh + 1, { request: 'fixture' }),
    { ts: fresh + 2, type: 'say', say: 'api_req_started', text: 'not json' },
  ]));
  const roo = join(clineTask(home, 'rooveterinaryinc.roo-cline', 'fixture-task-2'), 'ui_messages.json');
  fs.mkdirSync(join(roo, '..'), { recursive: true });
  fs.writeFileSync(roo, JSON.stringify([apiReq(old, { ...tokens, apiProtocol: 'anthropic' }), apiReq(fresh, { ...tokens, apiProtocol: 'anthropic' })]));
  fs.writeFileSync(join(roo, '..', 'api_conversation_history.json'), JSON.stringify([{ role: 'user', content: '<environment_details>\n<model>fixture-roo-model</model>\n</environment_details>' }]));
  const kilo = join(clineTask(home, 'kilocode.kilo-code', 'fixture-task-3'), 'ui_messages.json');
  fs.mkdirSync(join(kilo, '..'), { recursive: true });
  fs.writeFileSync(kilo, JSON.stringify([apiReq(old, { ...tokens, apiProtocol: 'openai', cost: 0 }, { modelInfo: { modelId: 'fixture-vendor/fixture-model' } })]));
  const first = await run(home, {}, undefined, { platform: 'darwin' });
  assert.deepEqual(first.rows.map((row) => [row.extId, row.client, row.model, row.provider, row.input, row.cached, row.cacheWrite, row.output, row.knownCost]), [
    [`cline:saoudrizwan.claude-dev:fixture-task-1:${fresh}`, 'Cline', 'fixture-claude', 'anthropic', 1700, 600, 100, 50, 0.02],
    [`cline:rooveterinaryinc.roo-cline:fixture-task-2:${old}`, 'Roo Code', 'fixture-roo-model', 'anthropic', 1700, 600, 100, 50, 0.02],
    [`cline:rooveterinaryinc.roo-cline:fixture-task-2:${fresh}`, 'Roo Code', 'fixture-roo-model', 'anthropic', 1000, 600, 100, 50, 0.02],
    [`cline:kilocode.kilo-code:fixture-task-3:${old}`, 'Kilo Code', 'fixture-vendor/fixture-model', 'fixture-vendor', 1000, 600, 100, 50, null],
  ]);
  assert.equal(first.rows[0].session, 'fixture-task-1');
  assert.equal(first.summary.sources.find((source) => source.id === 'cline').skipped, 1);
  const quiet = await run(home, first.state, undefined, { platform: 'darwin' });
  assert.equal(quiet.rows.length, 0);
  // A rewritten file is read whole again and its earlier calls keep their ids.
  const entries = JSON.parse(fs.readFileSync(cline, 'utf8'));
  entries[2] = apiReq(fresh + 1, tokens);
  fs.writeFileSync(cline, JSON.stringify(entries));
  const later = await run(home, quiet.state, undefined, { platform: 'darwin' });
  assert.deepEqual(later.rows.map((row) => row.extId), [`cline:saoudrizwan.claude-dev:fixture-task-1:${fresh}`, `cline:saoudrizwan.claude-dev:fixture-task-1:${fresh + 1}`]);
});

const qwenLine = (uuid, usage, extra = {}) => ({
  uuid, parentUuid: null, sessionId: 'fixture-qwen', timestamp: at(7), type: 'assistant', cwd: '/fixture/work/qwen-app', model: 'fixture-qwen-model',
  message: { role: 'model', parts: [{ text: 'fixture' }] }, usageMetadata: usage, ...extra,
});

test('Qwen Code assistant records map usageMetadata, read incrementally', async (t) => {
  const home = tempHome(t);
  const file = join(home, '.qwen', 'projects', 'fixture-project', 'chats', 'fixture-qwen.jsonl');
  write(file, [
    { uuid: 'q0', sessionId: 'fixture-qwen', timestamp: at(6), type: 'user', message: { role: 'user', parts: [{ text: 'fixture' }] } },
    qwenLine('q1', { promptTokenCount: 800, candidatesTokenCount: 60, thoughtsTokenCount: 20, cachedContentTokenCount: 300, totalTokenCount: 880 }),
    // Thoughts already inside candidates: the total shows it.
    qwenLine('q2', { promptTokenCount: 800, candidatesTokenCount: 60, thoughtsTokenCount: 20, totalTokenCount: 860 }),
    qwenLine('q-bad', { promptTokenCount: 1 }, { timestamp: 'never' }),
  ]);
  const first = await run(home);
  assert.deepEqual(first.rows.map((row) => [row.extId, row.input, row.cached, row.output, row.reasoning]), [
    ['qwen:fixture-qwen:q1', 800, 300, 80, 20], ['qwen:fixture-qwen:q2', 800, 0, 60, 20],
  ]);
  assert.deepEqual([first.rows[0].provider, first.rows[0].model, first.rows[0].project, first.rows[0].client], ['qwen', 'fixture-qwen-model', 'qwen-app', 'Qwen Code']);
  assert.equal(first.summary.sources.find((source) => source.id === 'qwen').skipped, 1);
  fs.appendFileSync(file, JSON.stringify(qwenLine('q3', { promptTokenCount: 10, candidatesTokenCount: 1 })) + '\n');
  const second = await run(home, first.state);
  assert.deepEqual(second.rows.map((row) => row.extId), ['qwen:fixture-qwen:q3']);
});

test('only reads just the given files, each through its own source', async (t) => {
  const home = tempHome(t);
  write(claudeFile(home, 'a.jsonl'), [claudeLine('msg_fixture_only_a')]);
  write(claudeFile(home, 'b.jsonl'), [claudeLine('msg_fixture_only_b')]);
  write(codexFile(home, 'rollout-only.jsonl'), [meta('fixture-only'), turn(1), record(2, 'resp_fixture_only', usage(10, 0, 1))]);
  const outside = join(home, 'elsewhere', 'c.jsonl');
  write(outside, [claudeLine('msg_fixture_outside')]);
  const { rows, summary } = await run(home, {}, undefined, { only: [claudeFile(home, 'b.jsonl'), outside] });
  assert.deepEqual(rows.map((row) => row.extId), ['msg_fixture_only_b']);
  const keys = Object.fromEntries(summary.sources.map((source) => [source.id, source.keys]));
  assert.deepEqual(keys['claude-code'], [`claude:${claudeFile(home, 'b.jsonl')}`]);
  assert.deepEqual(keys.codex, []);
});

test('extra folders are read with their label as account and keep one key per file', async (t) => {
  const home = tempHome(t);
  write(claudeFile(home), [claudeLine('msg_fixture_default')]);
  const second = join(home, 'work-claude');
  const file = join(second, 'projects', 'fixture-project', 'session.jsonl');
  write(file, [claudeLine('msg_fixture_work')]);
  const codexHome = join(home, 'work-codex');
  write(join(codexHome, 'sessions', 'rollout-work.jsonl'), [meta('fixture-work'), turn(1), record(2, 'resp_fixture_work', usage(10, 0, 1))]);
  const extraRoots = [
    { source: 'claude-code', path: second, label: 'Work' },
    // The same folder twice keeps its files once.
    { source: 'claude-code', path: join(second, 'projects'), label: 'Work again' },
    { source: 'codex', path: codexHome, label: 'Work' },
  ];
  const { rows, summary } = await run(home, {}, undefined, { extraRoots });
  assert.deepEqual(rows.map((row) => [row.extId, row.account]), [['msg_fixture_default', null], ['msg_fixture_work', 'Work'], ['resp_fixture_work', 'Work']]);
  const claude = summary.sources.find((source) => source.id === 'claude-code');
  assert.deepEqual(claude.keys, [`claude:${claudeFile(home)}`, `claude:${file}`]);
  assert.deepEqual(claude.roots, [join(home, '.claude', 'projects'), join(second, 'projects')]);
});

test('runImport passes only and extraRoots to the worker', async (t) => {
  const home = tempHome(t);
  write(claudeFile(home), [claudeLine('msg_fixture_default')]);
  const file = join(home, 'work-claude', 'projects', 'fixture-project', 'session.jsonl');
  write(file, [claudeLine('msg_fixture_worker')]);
  const stored = [];
  await runImport({ home, env: {}, platform: process.platform, state: {}, only: [file],
    extraRoots: [{ source: 'claude-code', path: join(home, 'work-claude'), label: 'Work' }], onBatch: (batch) => stored.push(...batch.rows) });
  assert.deepEqual(stored.map((row) => [row.extId, row.account]), [['msg_fixture_worker', 'Work']]);
});

test('Qwen Code honours QWEN_RUNTIME_DIR and QWEN_HOME', async (t) => {
  const { importQwen } = require('../desktop/importers/qwen.cjs');
  const home = tempHome(t);
  const usage = { promptTokenCount: 10, candidatesTokenCount: 1 };
  for (const name of ['runtime', 'qwen-home']) write(join(home, name, 'projects', 'fixture-project', 'chats', `${name}.jsonl`), [qwenLine(name, usage)]);
  const read = async (env) => {
    const rows = [];
    const summary = await importQwen({ home, env, state: {}, commit: async (batch) => rows.push(...batch.rows) });
    return [summary.roots, rows.map((row) => row.extId)];
  };
  assert.deepEqual(await read({ QWEN_HOME: join(home, 'qwen-home') }), [[join(home, 'qwen-home', 'projects')], ['qwen:fixture-qwen:qwen-home']]);
  // The runtime folder wins over the home folder, as in Qwen Code's Storage.getRuntimeBaseDir.
  assert.deepEqual(await read({ QWEN_HOME: join(home, 'qwen-home'), QWEN_RUNTIME_DIR: join(home, 'runtime') }),
    [[join(home, 'runtime', 'projects')], ['qwen:fixture-qwen:runtime']]);
});
