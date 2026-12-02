'use strict';
// Fixture shape copied from tokscale (https://github.com/junhoyeo/tokscale), MIT License, Copyright (c) 2025 Junho Yeo.

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importAugment } = require('../desktop/importers/augment.cjs');

function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'uh-augment-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

async function run(home, state = {}, extra) {
  const rows = [];
  const states = { ...state };
  const summary = await importAugment({ home, env: {}, platform: 'darwin', state, extra, commit: async (batch) => {
    rows.push(...batch.rows);
    Object.assign(states, batch.states);
  } });
  return { rows, states, summary };
}

const usage = (input, output, read, write) => ({ input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write });
const turn = (minute, fields, nodes, extra = {}) => ({
  completed: true, finishedAt: `2026-11-30T10:0${minute}:00.000Z`, ...extra, exchange: { ...fields, response_nodes: nodes },
});
const session = (turns) => JSON.stringify({ sessionId: 'fixture-session', agentState: { modelId: 'fixture-default' }, chatHistory: turns });

test('augment reads one row per completed turn and adds nothing on a second run', async (t) => {
  const home = tempHome(t);
  const dir = join(home, '.augment', 'sessions');
  fs.mkdirSync(join(dir, 'nested'), { recursive: true });
  const file = join(dir, 'fixture-file.json');
  fs.writeFileSync(file, session([
    turn(1, { model_id: 'fixture-model', request_id: 'req-1' }, [{ type: 1 }, { token_usage: usage(1000, 50, 200, 0) }], { sequenceId: 1 }),
    // Two usage nodes: the last one wins, they are not added up.
    turn(2, {}, [{ token_usage: usage(1, 1, 0, 0) }, { token_usage: usage(400, 100, 800, 25) }, { token_usage: usage(0, 0, 0, 0) }], { sequenceId: 'seq-a' }),
    turn(3, { model_id: 'fixture-model' }, [{ token_usage: usage(9, 9, 9, 9) }], { completed: false }),
    turn(4, { model_id: 'fixture-model' }, []),
    'not a turn',
    turn(5, {}, [{ token_usage: usage(7, 3, 0, 0) }]),
  ]));
  fs.writeFileSync(join(dir, 'nested', 'other.json'), session([turn(1, { request_id: 'nested' }, [{ token_usage: usage(1, 1, 1, 1) }])]));
  fs.writeFileSync(join(dir, 'broken.json'), '{"chatHistory": [');

  const first = await run(home);
  assert.equal(first.summary.found, true);
  assert.equal(first.summary.skipped, 1);
  // input is the whole prompt, so the disjoint cache reads and writes are added back.
  assert.deepEqual(first.rows.map((row) => [row.extId, row.model, row.input, row.cached, row.cacheWrite, row.output, row.at]), [
    ['augment:fixture-session:req:req-1', 'fixture-model', 1200, 200, 0, 50, '2026-11-30T10:01:00.000Z'],
    ['augment:fixture-session:seq:seq-a', 'fixture-default', 1225, 800, 25, 100, '2026-11-30T10:02:00.000Z'],
    ['augment:fixture-session:turn:5', 'fixture-default', 7, 0, 0, 3, '2026-11-30T10:05:00.000Z'],
  ]);
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, first.rows.length);
  assert.deepEqual({ ...first.rows[0], extId: null, at: null, model: null }, {
    source: 'augment', extId: null, at: null, provider: 'augment', model: null, client: 'Augment', project: null, branch: null,
    session: 'fixture-session', endpoint: 'augment', status: 200, milliseconds: null, input: 1200, cached: 200, cacheWrite: 0, cacheWrite1h: 0,
    output: 50, reasoning: null, speed: null, geo: null, keyHint: null, knownCost: null, agent: null, via: 'cli', seat: null, account: null,
  });

  const second = await run(home, first.states);
  assert.equal(second.rows.length, 0);
});

test('augment falls back to the file name and reads an added folder', async (t) => {
  const home = tempHome(t);
  const added = join(home, 'elsewhere');
  fs.mkdirSync(join(added, '.augment', 'sessions'), { recursive: true });
  fs.writeFileSync(join(added, '.augment', 'sessions', 'from-name.json'),
    JSON.stringify({ chatHistory: [turn(1, { model_id: 'fixture-model' }, [{ token_usage: usage(10, 5, 0, 0) }])] }));
  const { rows, summary } = await run(home, {}, [{ source: 'augment', path: added, label: 'work' }]);
  assert.equal(summary.found, true);
  assert.deepEqual(rows.map((row) => [row.extId, row.session, row.account]), [['augment:from-name:turn:0', 'from-name', 'work']]);
});
