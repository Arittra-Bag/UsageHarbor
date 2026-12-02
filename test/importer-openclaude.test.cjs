'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importOpenClaude } = require('../desktop/importers/openclaude.cjs');

// Every fixture below is synthetic.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-openclaude-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

function write(file, lines) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, lines.map((line) => JSON.stringify(line) + '\n').join(''));
}

async function run(home, state = {}, extra) {
  const rows = [];
  const summary = await importOpenClaude({
    home, env: {}, platform: process.platform, state, extra,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { summary, rows, state };
}

const line = (uuid, id, fields = {}) => ({
  parentUuid: null, isSidechain: false, type: 'assistant', uuid, timestamp: '2026-11-30T10:00:00.000Z',
  cwd: '/fixture/work/oc-app', sessionId: 'fixture-oc', gitBranch: 'main',
  message: {
    ...(id ? { id } : {}), model: 'fixture-deepseek', type: 'message', role: 'assistant', content: [],
    usage: { input_tokens: 100, cache_read_input_tokens: 40, cache_creation_input_tokens: 10, output_tokens: 25 },
  },
  ...fields,
});

test('OpenClaude transcripts map Claude Code usage, dedupe content blocks and resume from state', async (t) => {
  const home = tempHome(t);
  const dir = join(home, '.openclaude', 'projects', '-fixture-work-oc-app');
  write(join(dir, 'fixture-oc.jsonl'), [
    { type: 'user', uuid: 'u0', sessionId: 'fixture-oc', timestamp: '2026-11-30T09:59:00.000Z', message: { role: 'user', content: 'fixture' } },
    line('a1', 'msg_1'),
    line('a2', 'msg_1'),
    line('a3', null),
    line('a4', 'msg_2', { isSidechain: true }),
    line('a5', 'msg_3', { message: { id: 'msg_3', model: '<synthetic>', usage: { input_tokens: 1, output_tokens: 1 } } }),
  ]);
  write(join(dir, 'fixture-oc.replay.json'), [line('r1', 'msg_replay')]);

  const first = await run(home);
  assert.deepEqual(first.rows.map((row) => row.extId), ['openclaude:fixture-oc:msg_1', 'openclaude:fixture-oc:a3', 'openclaude:fixture-oc:msg_2']);
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, 3);
  assert.deepEqual(
    [first.rows[0].source, first.rows[0].provider, first.rows[0].model, first.rows[0].client, first.rows[0].session, first.rows[0].project],
    ['openclaude', null, 'fixture-deepseek', 'OpenClaude', 'fixture-oc', 'oc-app'],
  );
  assert.deepEqual([first.rows[0].input, first.rows[0].cached, first.rows[0].cacheWrite, first.rows[0].output], [150, 40, 10, 25]);
  assert.deepEqual(first.rows.map((row) => row.agent), ['main', 'main', 'subagent']);
  assert.equal(first.summary.found, true);
  assert.equal(first.summary.files, 1);

  const second = await run(home, first.state);
  assert.equal(second.rows.length, 0);
});

test('OpenClaude reads an extra root and reports nothing found on an empty home', async (t) => {
  const home = tempHome(t);
  assert.equal((await run(home)).summary.found, false);
  const base = join(home, 'elsewhere');
  write(join(base, 'projects', 'p', 's.jsonl'), [line('b1', 'msg_b', { sessionId: 'fixture-extra' })]);
  const { rows } = await run(home, {}, [{ source: 'openclaude', path: base }]);
  assert.deepEqual(rows.map((row) => row.extId), ['openclaude:fixture-extra:msg_b']);
});

test('OpenClaude honours OPENCLAUDE_CONFIG_DIR', async (t) => {
  const home = tempHome(t);
  const moved = join(home, 'elsewhere', 'oc');
  write(join(moved, 'projects', 'fixture-app', 'fixture-oc.jsonl'), [line('u-1', 'msg_1')]);
  const rows = [];
  const summary = await importOpenClaude({ home, env: { OPENCLAUDE_CONFIG_DIR: moved }, state: {}, commit: async (batch) => rows.push(...batch.rows) });
  assert.deepEqual(summary.roots, [join(moved, 'projects')]);
  assert.deepEqual(rows.map((row) => row.extId), ['openclaude:fixture-oc:msg_1']);
});
