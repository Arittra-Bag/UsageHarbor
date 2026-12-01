'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const { join } = require('node:path');
const { importCline } = require('../desktop/importers/cline.cjs');

function tempHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), 'uh-cline-v2-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function write(file, data) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
}

async function run(home, options = {}, state = {}) {
  const rows = [];
  const summary = await importCline({
    home, env: {}, platform: 'darwin', state, ...options,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { rows, state, summary };
}

const fresh = Date.parse('2026-11-30T10:00:00Z');
const metrics = (inputTokens, extra = {}) => ({ inputTokens, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 10, cost: 0.01, ...extra });

function cliSession(sessions, id, messages, meta = {}) {
  write(join(sessions, id, `${id}.json`), { session_id: id, model: 'fixture-session-model', provider: 'cline-pass', cwd: '/fixture/work/cli-app', started_at: fresh, ...meta });
  write(join(sessions, id, `${id}.messages.json`), { version: 1, sessionId: id, messages });
}

test('Cline CLI sessions map per message metrics, fall back to the usage rollup and dedupe by message', async (t) => {
  const home = tempHome(t);
  const sessions = join(home, '.cline', 'data', 'sessions');
  cliSession(sessions, 'fixture-cli-1', [
    { role: 'user', content: 'fixture' },
    { role: 'assistant', id: 'm1', ts: fresh + 1, modelInfo: { id: 'fixture/model', provider: 'anthropic' }, metrics: metrics(100) },
    // Cache counts above the gross input are kept whole.
    { role: 'assistant', id: 'm2', ts: fresh + 2, metrics: metrics(5) },
    { role: 'assistant', id: 'm3', ts: fresh + 3, metrics: { inputTokens: 0, outputTokens: 0 } },
  ]);
  cliSession(sessions, 'fixture-cli-2', [{ role: 'assistant', id: 'm1', content: [] }], {
    ended_at: fresh + 9, metadata: { usage: { ...metrics(50), cost: undefined, totalCost: 0.5 }, aggregateUsage: metrics(999) },
  });
  const first = await run(home);
  assert.deepEqual(first.rows.map((row) => [row.extId, row.client, row.via, row.model, row.provider, row.session, row.project, row.input, row.cached, row.cacheWrite, row.output, row.knownCost]), [
    ['cline-cli:fixture-cli-1:m1', 'Cline CLI', 'cli', 'fixture/model', 'anthropic', 'fixture-cli-1', 'cli-app', 100, 30, 10, 20, 0.01],
    ['cline-cli:fixture-cli-1:m2', 'Cline CLI', 'cli', 'fixture-session-model', 'cline-pass', 'fixture-cli-1', 'cli-app', 40, 30, 10, 20, 0.01],
    ['cline-cli:fixture-cli-2:rollup', 'Cline CLI', 'cli', 'fixture-session-model', 'cline-pass', 'fixture-cli-2', 'cli-app', 50, 30, 10, 20, 0.5],
  ]);
  assert.equal(first.rows[0].at, new Date(fresh + 1).toISOString());
  assert.equal(first.rows[2].granularity, 'session');
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, first.rows.length);
  const again = await run(home, {}, first.state);
  assert.equal(again.rows.length, 0);
});

test('Cline CLI honours CLINE_SESSION_DATA_DIR, CLINE_DATA_DIR and CLINE_DIR in that order', async (t) => {
  const home = tempHome(t);
  for (const name of ['a', 'b', 'c']) cliSession(join(home, name, 'sessions'), `fixture-${name}`, [{ role: 'assistant', id: 'm', ts: fresh, metrics: metrics(100) }]);
  cliSession(join(home, 'c', 'data', 'sessions'), 'fixture-root', [{ role: 'assistant', id: 'm', ts: fresh, metrics: metrics(100) }]);
  const sessions = async (env) => (await run(home, { env })).rows.map((row) => row.session);
  assert.deepEqual(await sessions({ CLINE_SESSION_DATA_DIR: join(home, 'a', 'sessions'), CLINE_DATA_DIR: join(home, 'b') }), ['fixture-a']);
  assert.deepEqual(await sessions({ CLINE_SESSION_DATA_DIR: ' ', CLINE_DATA_DIR: join(home, 'b') }), ['fixture-b']);
  assert.deepEqual(await sessions({ CLINE_DIR: join(home, 'c') }), ['fixture-root']);
});

test('remote VS Code servers and Zoo Code tasks are read', async (t) => {
  const home = tempHome(t);
  const task = (base, extension, id) => join(home, base, 'data', 'User', 'globalStorage', extension, 'tasks', id, 'ui_messages.json');
  const request = (ts) => ({ ts, type: 'say', say: 'api_req_started', text: JSON.stringify({ tokensIn: 1000, tokensOut: 50, cacheReads: 600, cacheWrites: 100, cost: 0.02, apiProtocol: 'anthropic' }), modelInfo: { modelId: 'fixture-model' } });
  write(task('.vscode-server', 'saoudrizwan.claude-dev', 'fixture-remote'), [request(fresh)]);
  write(task('.vscode-server-insiders', 'zoocodeorganization.zoo-code', 'fixture-zoo'), [request(fresh)]);
  const first = await run(home, { platform: 'linux' });
  assert.deepEqual(first.rows.map((row) => [row.extId, row.client, row.via, row.input, row.cached, row.cacheWrite]), [
    [`cline:saoudrizwan.claude-dev:fixture-remote:${fresh}`, 'Cline', 'vscode', 1700, 600, 100],
    // Zoo Code shares Roo's gross tokensIn.
    [`cline:zoocodeorganization.zoo-code:fixture-zoo:${fresh}`, 'Zoo Code', 'vscode', 1000, 600, 100],
  ]);
  assert.equal((await run(home, { platform: 'linux' }, first.state)).rows.length, 0);
});
