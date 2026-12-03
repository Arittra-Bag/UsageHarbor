'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importCopilot } = require('../desktop/importers/copilot.cjs');

// Every fixture below is synthetic. The shutdown shape follows CodeBurn's agent-host fixture.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-copilot-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

function session(home, id, clientLine, lines) {
  const dir = join(home, '.copilot', 'session-state', id);
  fs.mkdirSync(dir, { recursive: true });
  if (clientLine !== null) fs.writeFileSync(join(dir, 'workspace.yaml'), `id: ${id}\ncwd: /fixture/app\n${clientLine}\n`);
  const file = join(dir, 'events.jsonl');
  fs.writeFileSync(file, lines.map((line) => JSON.stringify(line) + '\n').join(''));
  return file;
}

async function run(home, state = {}, env = {}) {
  const batches = [];
  const summary = await importCopilot({ home, env, platform: 'darwin', state, onProgress: () => {}, commit: async (batch) => {
    batches.push(batch);
    Object.assign(state, batch.states);
  } });
  return { summary, state, rows: batches.flatMap((batch) => batch.rows), limits: batches.map((batch) => batch.limits).filter(Boolean) };
}

const at = (minute) => new Date(Date.UTC(2026, 10, 20, 9, minute)).toISOString();
const event = (type, minute, data) => ({ type, data, id: `fixture-${type}-${minute}`, timestamp: at(minute), parentId: null });
const start = (id) => event('session.start', 0, { sessionId: id, selectedModel: 'fixture-mini', context: { cwd: '/fixture/work/host-app' } });
const shutdown = (minute, input, output, nano) => event('session.shutdown', minute, { shutdownType: 'routine', currentModel: 'fixture-mini',
  modelMetrics: { 'fixture-mini': { requests: { count: 3, cost: 0 }, totalNanoAiu: nano,
    usage: { inputTokens: input, outputTokens: output, cacheReadTokens: input / 2, cacheWriteTokens: 0, reasoningTokens: 10 } } } });

test('agent-host sessions with only a shutdown rollup give one session row per leg', async (t) => {
  const home = tempHome(t);
  const file = session(home, 'fixture-host', 'client_name: vscode-agent-host', [
    start('fixture-host'),
    event('assistant.message', 1, { content: 'fixture' }),
    event('session.usage_checkpoint', 2, { totalNanoAiu: 1e8 }),
    shutdown(3, 4000, 200, 2e8),
  ]);
  const first = await run(home);
  assert.equal(first.rows.length, 1);
  assert.deepEqual({ ...first.rows[0] }, {
    source: 'copilot', provider: 'copilot', client: 'Copilot CLI', project: 'host-app', branch: null, session: 'fixture-host',
    endpoint: 'copilot', status: 200, cacheWrite1h: 0, speed: null, geo: null, keyHint: null, via: 'vscode',
    extId: 'copilot:fixture-host:shutdown:1', at: at(3), model: 'fixture-mini', milliseconds: null, input: 4000, cached: 2000,
    cacheWrite: 0, output: 200, reasoning: 10, knownCost: 0.002, agent: 'main', granularity: 'session', account: null,
  });
  assert.equal((await run(home, first.state)).rows.length, 0);

  // A resumed leg repeats the earlier totals, so only the growth is new.
  fs.appendFileSync(file, [start('fixture-host'), shutdown(9, 5000, 260, 3e8)].map((line) => JSON.stringify(line) + '\n').join(''));
  const resumed = await run(home, first.state);
  assert.deepEqual(resumed.rows.map((row) => [row.extId, row.input, row.cached, row.output, row.reasoning, row.knownCost]),
    [['copilot:fixture-host:shutdown:2', 1000, 500, 60, 0, 0.001]]);
  assert.equal((await run(home, resumed.state)).rows.length, 0);
});

test('CLI sessions skip the rollup, keep quota readings and map client_name to via', async (t) => {
  const home = tempHome(t);
  session(home, 'fixture-cli', 'client_name: github/cli', [
    start('fixture-cli'),
    event('session.usage_record', 1, { usage: { model: 'fixture-mini', inputTokens: 900, outputTokens: 40, cacheReadTokens: 300,
      cacheWriteTokens: 0, serviceRequestId: 'svc-fixture-cli', copilotUsage: { totalNanoAiu: 1e8 } } }),
    event('model.model_call_success', 2, { quotaSnapshots: { premium_interactions: { remainingPercentage: 75, usedRequests: 75,
      entitlementRequests: 300, resetDate: '2026-12-01T00:00:00Z' } } }),
    shutdown(3, 900, 40, 1e8),
  ]);
  session(home, 'fixture-other', "client_name: 'fixture-ide' # comment", [start('fixture-other'), shutdown(4, 100, 5, 0)]);
  session(home, 'fixture-plain', null, [start('fixture-plain'), shutdown(5, 100, 5, 0)]);
  const { rows, limits } = await run(home);
  assert.deepEqual(rows.map((row) => [row.extId, row.via, row.granularity]).sort(), [
    ['copilot:fixture-other:shutdown:1', 'fixture-ide', 'session'],
    ['copilot:fixture-plain:shutdown:1', undefined, 'session'],
    ['copilot:svc-fixture-cli', 'cli', undefined],
  ]);
  assert.equal(new Set(rows.map((row) => row.extId)).size, rows.length);
  assert.equal(limits.at(-1).copilot.windows[0].usedPercent, 25);
});

test('COPILOT_HOME moves the Copilot CLI folder', async (t) => {
  const home = tempHome(t);
  const moved = tempHome(t);
  session(moved, 'fixture-moved', 'client_name: github/cli', [
    start('fixture-moved'),
    event('session.usage_record', 1, { usage: { model: 'fixture-mini', inputTokens: 900, outputTokens: 40, serviceRequestId: 'svc-fixture-moved' } }),
  ]);
  assert.equal((await run(home)).rows.length, 0);
  const { rows } = await run(home, {}, { COPILOT_HOME: join(moved, '.copilot') });
  assert.deepEqual(rows.map((row) => row.extId), ['copilot:svc-fixture-moved']);
});

test('a session read before the calls key existed does not count its rollup again', async (t) => {
  const home = tempHome(t);
  const file = session(home, 'fixture-upgrade', 'client_name: github/cli', [
    start('fixture-upgrade'),
    event('session.usage_record', 1, { usage: { model: 'fixture-mini', inputTokens: 900, outputTokens: 40, serviceRequestId: 'svc-fixture-upgrade' } }),
  ]);
  const first = await run(home);
  assert.equal(first.rows.length, 1);
  // The saved ctx of an older build has no calls key.
  for (const saved of Object.values(first.state)) delete saved.ctx?.calls;
  fs.appendFileSync(file, JSON.stringify(shutdown(3, 900, 40, 1e8)) + '\n');
  assert.equal((await run(home, first.state)).rows.length, 0);
});

test('a hostile workspace.yaml is read in linear time', async (t) => {
  const home = tempHome(t);
  session(home, 'fixture-hostile', `client_name: x${' '.repeat(200000)}x`, [start('fixture-hostile'), shutdown(4, 100, 5, 0)]);
  const began = Date.now();
  const { rows } = await run(home);
  assert.ok(Date.now() - began < 1000);
  assert.equal(rows[0].via, `x${' '.repeat(200000)}x`);
});
