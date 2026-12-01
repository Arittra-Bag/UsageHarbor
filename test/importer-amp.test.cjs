'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importAmp } = require('../desktop/importers/amp.cjs');

function writeThread(dir, thread) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(dir, `${thread.id}.json`), JSON.stringify(thread));
}

async function run(options) {
  const rows = [];
  const states = {};
  const summary = await importAmp({ env: {}, platform: 'darwin', state: {}, ...options, commit: async (batch) => {
    rows.push(...batch.rows);
    Object.assign(states, batch.states);
  } });
  return { rows, states, summary };
}

test('amp reads usage ledger events with cache tokens from the billed message', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-amp-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  writeThread(join(home, '.local', 'share', 'amp', 'threads'), {
    id: 'T-fixture-1',
    messages: [
      { role: 'user', messageId: 0, content: 'fixture' },
      { role: 'assistant', messageId: 1, usage: { cacheReadInputTokens: 300, cacheCreationInputTokens: 40 } },
    ],
    usageLedger: { events: [
      { id: 'e1', timestamp: '2026-11-30T10:00:00.000Z', model: 'claude-sonnet-4-5', tokens: { input: 100, output: 50, total: 500 }, toMessageId: 1, credits: 1.5 },
      { id: 'e2', timestamp: '2026-11-30T10:01:00.000Z', model: 'gpt-5', tokens: { input: 10, output: 5, total: 15 }, credits: 0.2 },
      { id: 'e-bad', timestamp: 'never', model: 'gpt-5', tokens: { input: 1, output: 1, total: 2 } },
    ] },
  });

  const first = await run({ home });
  assert.equal(first.summary.found, true);
  assert.equal(first.summary.skipped, 1);
  assert.deepEqual(first.rows.map((row) => [row.extId, row.model, row.session, row.input, row.cached, row.cacheWrite, row.output, row.knownCost]), [
    // total 500 minus 100 + 50 + 300 + 40 leaves 10 more output.
    ['amp:T-fixture-1:e1', 'claude-sonnet-4-5', 'T-fixture-1', 440, 300, 40, 60, null],
    ['amp:T-fixture-1:e2', 'gpt-5', 'T-fixture-1', 10, 0, 0, 5, null],
  ]);
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, first.rows.length);
  assert.equal(first.rows[0].source, 'amp');

  const second = await run({ home, state: first.states });
  assert.equal(second.rows.length, 0);
});

test('amp honours AMP_DATA_DIR as a comma separated list', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-amp-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  const event = { id: 7, timestamp: '2026-11-30T10:00:00.000Z', model: 'gpt-5', tokens: { input: 1, output: 2, total: 3 } };
  writeThread(join(home, 'a', 'threads', 'nested'), { id: 'T-a', usageLedger: { events: [event] } });
  writeThread(join(home, 'b', 'threads'), { id: 'T-b', usageLedger: { events: [event] } });
  const { rows } = await run({ home, env: { AMP_DATA_DIR: `${join(home, 'a')}, ${join(home, 'b')}` } });
  assert.deepEqual(rows.map((row) => row.extId).sort(), ['amp:T-a:7', 'amp:T-b:7']);
});
