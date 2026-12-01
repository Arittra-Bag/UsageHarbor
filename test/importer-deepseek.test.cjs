'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importDeepSeek } = require('../desktop/importers/deepseek.cjs');

// Every fixture below is synthetic.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-dsh-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

const jsonl = (events) => events.map((event) => JSON.stringify(event) + '\n').join('');

function write(file, data) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, data);
}

async function run(options) {
  const state = options.state ?? {};
  const rows = [];
  const summary = await importDeepSeek({
    env: {}, platform: process.platform, ...options, state,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { summary, rows, state };
}

const usage = (input, output, read = 0, write = 0, reasoning) => ({ inputTokens: input, outputTokens: output, cacheReadTokens: read, cacheWriteTokens: write, reasoningTokens: reasoning });
const head = (version, id, extra = {}) => ({ type: 'session', version, id, createdAt: 1786707340000, cwd: '/work/harbor', delegationDepth: 0, isSeeded: false, ...extra });
const request = (seq, model) => ({ type: 'request/header', seq, time: 1786707340000, data: { header: { config: { provider: 'deepseek-official', model } } } });
const message = (seq, turn, step, used, model = 'deepseek-v4-flash') => ({
  type: 'assistant/message', seq, time: 1786707340000 + seq,
  data: { turn, step, message: { role: 'assistant', source: { kind: 'model', provider: 'deepseek-official', model } }, usage: used },
});

test('DeepSeek Harness reads the newest generation, retries, forks and zstd frames once', async (t) => {
  const home = tempHome(t);
  const sessions = join(home, '.dsh', 'sessions', '--work-harbor--');
  // An old v0 snapshot beside the current v3 log is never read.
  write(join(sessions, 'retry', 'session.jsonl'), jsonl([head(0, 'retry'), message(0, 1, 1, usage(999, 999))]));
  write(join(sessions, 'retry', 'session.v3.jsonl'), jsonl([
    head(3, 'retry'),
    { type: 'turn/start', seq: 0, time: 1786707340000, data: { turn: 1 } },
    request(1, 'deepseek-v4-flash'),
    { type: 'assistant/attempt', seq: 2, time: 1786707340002, data: { turn: 1, step: 1, stream: [{ type: 'chunk', chunk: { type: 'usage', usage: usage(10, 4, 3, 2, 2) } }] } },
    { type: 'llm/retry-started', seq: 3, time: 1786707340003, data: { turn: 1, step: 1 } },
    message(4, 1, 1, usage(100, 20, 30, 5, 8)),
  ]) + 'not json\n');
  // A fork replays its parent's call before the inherited end-seed marker.
  write(join(sessions, 'fork', 'session.v2.jsonl'), jsonl([
    head(2, 'fork', { isSeeded: true, parentSession: 'retry' }),
    { type: 'turn/start', seq: 0, data: { turn: 1 } },
    message(1, 1, 1, usage(100, 20, 30, 5, 8)),
    { type: 'session/end-seed', seq: 2, data: { inherited: true } },
    { type: 'turn/start', seq: 3, data: { turn: 2 } },
    message(4, 2, 1, usage(7, 3), 'deepseek-v4-pro'),
  ]));
  // Each write is its own zstd frame, and a crashed write leaves a torn last frame.
  const frames = [
    jsonl([head(4, 'zipped'), { type: 'turn/start', seq: 0, data: { turn: 1 } }]),
    jsonl([message(1, 1, 1, usage(50, 10, 0, 0, 0))]),
    jsonl([message(2, 1, 2, usage(60, 11))]),
  ].map((part) => zlib.zstdCompressSync(part));
  write(join(sessions, 'zipped', 'session.v4.jsonl.zstd'), Buffer.concat([frames[0], frames[1], frames[2].subarray(0, frames[2].length - 3)]));

  const first = await run({ home });
  const byId = Object.fromEntries(first.rows.map((row) => [row.extId, row]));
  assert.deepEqual(Object.keys(byId).sort(), ['dsh:fork:2:1', 'dsh:retry:1:1', 'dsh:retry:1:1:attempt:2', 'dsh:zipped:1:1']);
  assert.equal(first.rows.length, 4);
  assert.deepEqual(
    [byId['dsh:retry:1:1:attempt:2'].input, byId['dsh:retry:1:1:attempt:2'].cached, byId['dsh:retry:1:1:attempt:2'].cacheWrite, byId['dsh:retry:1:1:attempt:2'].output, byId['dsh:retry:1:1:attempt:2'].reasoning],
    [135, 30, 5, 20, 8],
  );
  assert.equal(byId['dsh:retry:1:1'].input, 15);
  const fork = byId['dsh:fork:2:1'];
  assert.deepEqual([fork.model, fork.provider, fork.session, fork.project, fork.agent, fork.source], ['deepseek-v4-pro', 'deepseek-official', 'fork', 'harbor', 'main', 'deepseek-harness']);
  assert.equal(byId['dsh:zipped:1:1'].output, 10);
  assert.equal(first.summary.files, 3);
  assert.equal(first.summary.skipped, 1);

  const again = await run({ home, state: first.state });
  assert.equal(again.rows.length, 0);
});

test('DeepSeek Harness honours DSH_HOME and skips unknown versions', async (t) => {
  const home = tempHome(t);
  const custom = join(home, 'custom');
  write(join(custom, 'sessions', '--p--', 'a', 'session.v1.jsonl'), jsonl([
    head(1, 'a'),
    { type: 'turn/start', seq: 0, data: { turn: 1 } },
    { type: 'assistant/chunk', seq: 1, time: 1786707340000, data: { turn: 1, step: 1, chunk: { type: 'usage', usage: usage(5, 1) } } },
    message(2, 1, 1, usage(5, 2)),
  ]));
  write(join(custom, 'sessions', '--p--', 'b', 'session.v4.jsonl'), jsonl([head(4, 'b'), message(0, 1, 1, usage(1, 1))]));
  write(join(custom, 'sessions', '--p--', 'b', 'session.v9.jsonl'), jsonl([head(9, 'b'), message(0, 1, 1, usage(1, 1))]));
  const { rows, summary } = await run({ home, env: { DSH_HOME: custom } });
  assert.deepEqual(rows.map((row) => [row.extId, row.output]), [['dsh:a:1:1', 2]]);
  assert.equal(summary.skipped, 1);
});

test('a DeepSeek Harness log that grows is parsed from where the last run stopped', async (t) => {
  const home = tempHome(t);
  const dir = join(home, '.dsh', 'sessions', '--work-harbor--', 'grow');
  const plain = join(dir, 'session.v3.jsonl');
  write(plain, jsonl([head(3, 'grow'), { type: 'turn/start', seq: 0, data: { turn: 1 } }, request(1, 'deepseek-v4-flash'),
    { type: 'assistant/attempt', seq: 2, time: 1786707340002, data: { turn: 1, step: 1, stream: [{ type: 'chunk', chunk: { type: 'usage', usage: usage(10, 4) } }] } }]));
  const first = await run({ home });
  assert.deepEqual(first.rows.map((row) => row.extId), ['dsh:grow:1:1']);

  // A retry whose start is in the last run keeps its attempt number, and a torn last line waits for the next run.
  const added = jsonl([{ type: 'llm/retry-started', seq: 3, data: { turn: 1, step: 1 } }, message(4, 1, 1, usage(100, 20))]);
  const torn = JSON.stringify(message(5, 1, 2, usage(7, 3)));
  fs.appendFileSync(plain, added + torn.slice(0, 20));
  const second = await run({ home, state: first.state });
  assert.deepEqual(second.rows.map((row) => [row.extId, row.input, row.model, row.project]), [['dsh:grow:1:1:attempt:2', 100, 'deepseek-v4-flash', 'harbor']]);
  assert.equal(second.summary.bytes, Buffer.byteLength(added));
  assert.equal(second.summary.skipped, 0);

  fs.appendFileSync(plain, torn.slice(20) + '\n');
  const third = await run({ home, state: second.state });
  assert.deepEqual(third.rows.map((row) => [row.extId, row.output]), [['dsh:grow:1:2', 3]]);
  assert.equal(third.summary.bytes, Buffer.byteLength(torn) + 1);

  // A zstd log resumes after its last whole frame.
  const zipped = join(home, '.dsh', 'sessions', '--work-harbor--', 'zipped', 'session.v4.jsonl.zstd');
  write(zipped, zlib.zstdCompressSync(jsonl([head(4, 'zipped'), message(1, 1, 1, usage(50, 10))])));
  const fourth = await run({ home, state: third.state });
  assert.deepEqual(fourth.rows.map((row) => row.extId), ['dsh:zipped:1:1']);
  const frame = zlib.zstdCompressSync(jsonl([message(2, 1, 2, usage(60, 11))]));
  fs.appendFileSync(zipped, frame);
  const fifth = await run({ home, state: fourth.state });
  assert.deepEqual(fifth.rows.map((row) => row.extId), ['dsh:zipped:1:2']);
  assert.equal(fifth.summary.bytes, frame.length);

  // A fork whose end-seed marker was read in an earlier run keeps reading its own calls.
  const fork = join(home, '.dsh', 'sessions', '--work-harbor--', 'fork', 'session.v2.jsonl');
  write(fork, jsonl([head(2, 'fork', { isSeeded: true }), message(1, 1, 1, usage(100, 20)), { type: 'session/end-seed', seq: 2, data: { inherited: true } }]));
  const sixth = await run({ home, state: fifth.state });
  assert.equal(sixth.rows.length, 0);
  fs.appendFileSync(fork, jsonl([{ type: 'turn/start', seq: 3, data: { turn: 2 } }, message(4, 2, 1, usage(7, 3))]));
  assert.deepEqual((await run({ home, state: sixth.state })).rows.map((row) => row.extId), ['dsh:fork:2:1']);
});
