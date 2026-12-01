'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importGrok } = require('../desktop/importers/grok.cjs');

// Synthetic lines shaped like T3 Code's Grok fixtures.
function turn(sessionId, promptId, ms, usage) {
  return { timestamp: Math.floor(ms / 1000), method: '_x.ai/session/update', params: { sessionId, update: { sessionUpdate: 'turn_completed', prompt_id: promptId, usage }, _meta: { agentTimestampMs: ms } } };
}

function write(dir, lines) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(dir, 'summary.json'), '{}');
  fs.writeFileSync(join(dir, 'updates.jsonl'), lines.map((line) => JSON.stringify(line) + '\n').join(''));
}

async function run(options) {
  const rows = [];
  const state = options.state || {};
  const summary = await importGrok({ env: {}, platform: 'darwin', ...options, state, commit: async (batch) => {
    rows.push(...batch.rows);
    Object.assign(state, batch.states);
  } });
  return { summary, rows, state };
}

test('Grok Build turn_completed updates become rows, once', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-grok-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  const dir = join(home, '.grok', 'sessions', encodeURIComponent('/fixture/projects/harbor'), 'session-a');
  write(dir, [
    { params: { sessionId: 'session-a', update: { sessionUpdate: 'agent_message_chunk' }, _meta: { totalTokens: 900 } } },
    turn('session-a', 'prompt-1', 1786372566485, {
      inputTokens: 20272, outputTokens: 272, cachedReadTokens: 11264, cacheCreationTokens: 8, reasoningTokens: 180, costUsdTicks: 230272000,
      modelUsage: { 'grok-4.5-build': { inputTokens: 20272, outputTokens: 272, cachedReadTokens: 11264, cacheCreationTokens: 8, reasoningTokens: 180 } },
    }),
    // A resumed session reuses prompt ids, the later time keeps it apart.
    turn('session-a', 'prompt-1', 1786372600000, { inputTokens: 100, outputTokens: 10, costUsdTicks: 0 }),
  ]);

  const first = await run({ home });
  assert.equal(first.summary.found, true);
  assert.equal(first.rows.length, 2);
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, 2);
  const [row, plain] = first.rows;
  assert.deepEqual(
    { source: row.source, model: row.model, session: row.session, project: row.project, at: row.at, input: row.input, cached: row.cached, cacheWrite: row.cacheWrite, output: row.output, reasoning: row.reasoning },
    { source: 'grok-build', model: 'grok-4.5-build', session: 'session-a', project: 'harbor', at: '2026-08-10T14:36:06.485Z', input: 20272, cached: 11264, cacheWrite: 8, output: 272, reasoning: 180 },
  );
  assert.ok(Math.abs(row.knownCost - 0.0230272) < 1e-12);
  // A cost of 0 ticks is unknown, so the row is priced like any other.
  assert.deepEqual([plain.model, plain.input, plain.output, plain.knownCost], [null, 100, 10, null]);

  const second = await run({ home, state: first.state });
  assert.equal(second.rows.length, 0);
});

test('GROK_HOME moves the sessions folder', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-grok-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  const grokHome = join(home, 'AppData', 'grok');
  write(join(grokHome, 'sessions', encodeURIComponent('C:\\fixture\\app'), 'session-b'), [turn('session-b', 'p', 1786372566485, { inputTokens: 5, outputTokens: 2 })]);
  const { rows } = await run({ home, env: { GROK_HOME: grokHome }, platform: 'win32' });
  assert.deepEqual(rows.map((row) => [row.session, row.input, row.output]), [['session-b', 5, 2]]);
});
