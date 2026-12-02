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

test('a Cline CLI usage rollup that grows adds only the growth, once per run', async (t) => {
  const home = tempHome(t);
  const sessions = join(home, '.cline', 'data', 'sessions');
  // The message id changes the file's size, so the run sees the rewrite whatever the clock's resolution.
  const rollup = (usage, id) => cliSession(sessions, 'fixture-grow', [{ role: 'assistant', id, content: [] }], { ended_at: fresh + 9, metadata: { usage } });
  rollup(metrics(50), 'm1');
  const first = await run(home);
  assert.deepEqual(first.rows.map((row) => [row.extId, row.input, row.output, row.knownCost]), [['cline-cli:fixture-grow:rollup', 50, 20, 0.01]]);
  rollup(metrics(80, { outputTokens: 25, cacheReadTokens: 40, cost: 0.03 }), 'm12');
  const grown = await run(home, {}, first.state);
  assert.deepEqual(grown.rows.map((row) => [row.extId, row.input, row.cached, row.cacheWrite, row.output, row.knownCost.toFixed(2), row.granularity]),
    [['cline-cli:fixture-grow:50-20-30-10-0.01', 30, 10, 0, 5, '0.02', 'session']]);
  assert.equal((await run(home, {}, grown.state)).rows.length, 0);
});

test('a Cline CLI rollup that grows only in the session metadata is read again, in full and quick runs', async (t) => {
  const home = tempHome(t);
  const sessions = join(home, '.cline', 'data', 'sessions');
  const metaFile = join(sessions, 'fixture-meta', 'fixture-meta.json');
  let tick = 0;
  // Each write moves the file's time a second on, so a rewrite of the same size is seen on clocks with coarse ticks too.
  const meta = (usage) => {
    write(metaFile, { session_id: 'fixture-meta', model: 'fixture-session-model', cwd: '/fixture/work/cli-app', started_at: fresh, ended_at: fresh + 9, metadata: { usage } });
    const at = new Date(Date.now() + ++tick * 1000);
    fs.utimesSync(metaFile, at, at);
  };
  cliSession(sessions, 'fixture-meta', [{ role: 'assistant', id: 'm1', content: [] }]);
  meta(metrics(50));
  const first = await run(home);
  assert.deepEqual(first.rows.map((row) => row.input), [50]);
  // Only <id>.json changes, and 50 to 80 keeps its size, so only its time tells the runs apart.
  meta(metrics(80));
  const full = await run(home, {}, first.state);
  assert.deepEqual(full.rows.map((row) => [row.extId, row.input]), [['cline-cli:fixture-meta:50-20-30-10-0.01', 30]]);
  meta(metrics(100));
  const quick = await run(home, { only: [metaFile] }, full.state);
  assert.deepEqual(quick.rows.map((row) => row.input), [20]);
  assert.equal((await run(home, {}, quick.state)).rows.length, 0);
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

test('a Cline CLI rollup never counts a session twice after its read position is forgotten', async (t) => {
  const home = tempHome(t);
  const sessions = join(home, '.cline', 'data', 'sessions');
  const rollup = (inputTokens, id) => cliSession(sessions, 'fixture-lost', [{ role: 'assistant', id, content: [] }],
    { ended_at: fresh + 9, metadata: { usage: metrics(inputTokens, { outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cost: 0 }) } });
  // A session read just after it starts saves zero totals before any row.
  rollup(0, 'm');
  const start = await run(home);
  assert.equal(start.rows.length, 0);
  rollup(1000, 'm1');
  const first = await run(home, {}, start.state);
  // The file was missing for one full read, so its state is gone when it comes back grown.
  rollup(1500, 'm12');
  const back = await run(home);
  // The ledger keeps the first row of an id, so the same id again adds nothing.
  assert.deepEqual(back.rows.map((row) => row.extId), first.rows.map((row) => row.extId));
  rollup(2000, 'm123');
  const grown = await run(home, {}, back.state);
  assert.deepEqual(grown.rows.map((row) => row.input), [500]);
  assert.equal(first.rows.some((row) => row.extId === grown.rows[0].extId), false);
});
