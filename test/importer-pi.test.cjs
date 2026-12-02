'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importPi } = require('../desktop/importers/pi.cjs');

// Every fixture below is synthetic.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-pi-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

function write(file, lines) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, lines.map((line) => JSON.stringify(line) + '\n').join(''));
}

async function run(home, state = {}, extra) {
  const rows = [];
  const summary = await importPi({
    home, env: {}, platform: process.platform, state, extra,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { summary, rows, state };
}

const header = (id, fields = {}) => ({ type: 'session', version: 3, id, timestamp: '2026-11-30T10:00:00.000Z', cwd: '/fixture/projects/harbor', ...fields });
const usage = (fields = {}) => ({ input: 100, output: 50, cacheRead: 20, cacheWrite: 10, totalTokens: 180, ...fields });
const reply = (id, fields = {}, line = {}) => ({
  type: 'message', id, parentId: null, timestamp: '2026-11-30T10:00:01.000Z',
  message: { role: 'assistant', provider: 'anthropic', model: 'fixture-model', stopReason: 'stop', usage: usage(), ...fields },
  ...line,
});
const by = (rows, client) => rows.filter((row) => row.client === client);

test('Pi replies, usage records and summaries become rows, and a fork copy keeps its id', async (t) => {
  const home = tempHome(t);
  const sessions = join(home, '.pi', 'agent', 'sessions', '--fixture-projects-harbor--');
  const first = reply('a1', {
    responseId: 'resp_1', durationMs: 900,
    usage: usage({ cacheWrite1h: 4, reasoning: 5, cost: { total: 0.25 } }),
  });
  write(join(sessions, 'one.jsonl'), [
    header('pi-one'),
    { type: 'model_change', id: 'm0', timestamp: '2026-11-30T10:00:00.500Z', provider: 'openai', modelId: 'fixture-picked' },
    { type: 'usage', id: 'u0', timestamp: '2026-11-30T10:00:00.700Z', usage: usage({ input: 0, output: 0, cacheRead: 30, cacheWrite: 0 }) },
    { type: 'message', id: 'q1', timestamp: '2026-11-30T10:00:00.900Z', message: { role: 'user', content: 'fixture', usage: usage() } },
    first,
    reply('a2', { stopReason: 'error', usage: usage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }) }),
    { type: 'usage', id: 'u1', timestamp: '2026-11-30T10:00:02.000Z', provider: 'google', model: 'fixture-warm', usage: usage({ input: 7, output: 0, cacheRead: 0, cacheWrite: 0 }) },
    { type: 'compaction', id: 'c1', timestamp: '2026-11-30T10:00:03.000Z', usage: usage({ input: 9, output: 1, cacheRead: 0, cacheWrite: 0 }) },
    { type: 'message', id: 't1', timestamp: '2026-11-30T10:00:04.000Z', message: { role: 'toolResult', usage: usage({ input: 3, output: 2, cacheRead: 0, cacheWrite: 0 }) } },
    { type: 'custom', id: 'x1', timestamp: '2026-11-30T10:00:05.000Z', usage: usage() },
  ]);
  write(join(sessions, 'two.jsonl'), [header('pi-fork', { parentSession: join(sessions, 'one.jsonl') }), first]);

  const { summary, rows, state } = await run(home);
  assert.equal(summary.id, 'pi');
  assert.equal(summary.found, true);
  assert.equal(rows.length, 6);
  assert.ok(rows.every((row) => row.source === 'pi' && row.client === 'Pi' && row.project === 'harbor' && row.agent === 'main'));

  const [legacy, main, warm, compaction, tool, copy] = rows;
  assert.deepEqual([legacy.model, legacy.provider, legacy.cached, legacy.input], ['fixture-picked', 'openai', 30, 30]);
  assert.deepEqual(
    { extId: main.extId, session: main.session, model: main.model, provider: main.provider, at: main.at, milliseconds: main.milliseconds },
    { extId: 'pi:r:resp_1', session: 'pi-one', model: 'fixture-model', provider: 'anthropic', at: '2026-11-30T10:00:01.000Z', milliseconds: 900 },
  );
  // input holds the cache reads and writes too, as the ledger expects.
  assert.deepEqual(
    [main.input, main.cached, main.cacheWrite, main.cacheWrite1h, main.output, main.reasoning, main.knownCost],
    [130, 20, 10, 4, 50, 5, 0.25],
  );
  assert.deepEqual([warm.model, warm.provider, warm.input], ['fixture-warm', 'google', 7]);
  assert.deepEqual([compaction.model, compaction.input, tool.model, tool.output], ['tools/summaries', 9, 'tools/summaries', 2]);
  assert.deepEqual([copy.session, copy.extId], ['pi-fork', main.extId]);
  assert.equal(new Set(rows.map((row) => row.extId)).size, 5);

  const again = await run(home, state);
  assert.equal(again.rows.length, 0);

  // A later run starts past the header, so the session comes from the saved position.
  fs.appendFileSync(join(sessions, 'one.jsonl'), JSON.stringify(reply('a3', {}, { timestamp: '2026-11-30T10:05:00.000Z' })) + '\n');
  const later = await run(home, state);
  assert.deepEqual(later.rows.map((row) => [row.session, row.project, row.extId]), [['pi-one', 'harbor', 'pi:message:a3:2026-11-30T10:05:00.000Z']]);
});

test('each fork is read from its own folder under its own name', async (t) => {
  const home = tempHome(t);
  const omp = join(home, '.omp', 'agent', 'sessions', '--fixture--');
  const parent = '2026-11-30T10-00-00-000Z_0f0f0f0f-0000-4000-8000-000000000001';
  write(join(omp, `${parent}.jsonl`), [
    { type: 'title', v: 1, title: 'fixture title' },
    header('omp-one'),
    reply('a1', { responseId: 'resp_omp', stopReason: 'aborted', usage: usage({ cttl: { ephemeral1h: 6 } }) }),
    reply('a2', { responseId: 'resp_omp' }),
    { type: 'model_usage', id: 's1', timestamp: '2026-11-30T10:00:02.000Z', provider: 'openrouter', model: 'fixture-side', purpose: 'find', usage: usage() },
  ]);
  write(join(omp, parent, 'Explore.jsonl'), [header('omp-child'), reply('b1')]);

  const prime = join(home, '.prime', 'agent');
  write(join(prime, 'sessions', 'root.jsonl'), [
    header('prime-root', { rlmDepth: 0 }),
    reply('p1', { responseId: 'resp_prime' }),
    { type: 'child_usage_attributed', id: 'cu1', timestamp: '2026-11-30T10:00:02.000Z', targetId: 'p1', childUsage: usage(), aggregateUsage: usage({ input: 200 }) },
    { type: 'compaction', id: 'c1', timestamp: '2026-11-30T10:00:03.000Z', usage: usage() },
  ]);
  write(join(prime, 'session-artifacts', 'root', 'sub-1', 'child.jsonl'), [
    header('prime-child', { rlmDepth: 1, parentSession: join(prime, 'sessions', 'root.jsonl') }),
    reply('p2'),
  ]);
  write(join(prime, 'session-artifacts', 'root', 'rlm-subagents.jsonl'), [reply('p3')]);

  write(join(home, '.senpi', 'agent', 'sessions', '--fixture--', 'a.jsonl'), [header('senpi-one'), reply('s1')]);
  write(join(home, '.omo', 'agent', 'sessions', '--fixture--', 'b.jsonl'), [header('omo-one'), reply('s2')]);
  write(join(home, '.omo', 'senpi-task', 'children', 'c.jsonl'), [header('omo-child'), reply('s3')]);
  write(join(home, '.config', 'kimchi', 'harness', 'sessions', 'k.jsonl'), [header('kimchi-one'), reply('k1')]);
  // gajae-code may leave the time on the message only, in unix ms.
  write(join(home, '.gjc', 'agent', 'sessions', 'fixture-slug', 'g.jsonl'), [
    header('gjc-one'),
    reply('g1', { timestamp: Date.parse('2026-11-30T11:00:00.000Z') }, { timestamp: undefined }),
  ]);

  const { summary, rows, state } = await run(home);
  assert.equal(summary.roots.length, 8);
  assert.equal(summary.skipped, 0);
  assert.deepEqual(
    Object.fromEntries(['Pi', 'OMP', 'Prime Agent', 'Senpi', 'Kimchi', 'gajae-code'].map((client) => [client, by(rows, client).length])),
    { Pi: 0, OMP: 4, 'Prime Agent': 2, Senpi: 3, Kimchi: 1, 'gajae-code': 1 },
  );
  assert.equal(new Set(rows.map((row) => row.extId)).size, rows.length);

  const [aborted, finished, side, child] = by(rows, 'OMP');
  assert.notEqual(aborted.extId, 'pi:omp:r:resp_omp');
  assert.equal(aborted.cacheWrite1h, 6);
  assert.equal(finished.extId, 'pi:omp:r:resp_omp');
  assert.deepEqual([side.model, side.provider, side.agent], ['fixture-side', 'openrouter', 'main']);
  assert.deepEqual([child.session, child.agent], ['omp-child', 'subagent']);

  assert.deepEqual(by(rows, 'Prime Agent').map((row) => [row.session, row.agent, row.input]), [['prime-root', 'main', 130], ['prime-child', 'subagent', 130]]);
  assert.deepEqual(by(rows, 'Senpi').map((row) => [row.session, row.agent]), [['senpi-one', 'main'], ['omo-one', 'main'], ['omo-child', 'subagent']]);
  assert.deepEqual([by(rows, 'Kimchi')[0].session, by(rows, 'gajae-code')[0].at], ['kimchi-one', '2026-11-30T11:00:00.000Z']);

  const again = await run(home, state);
  assert.equal(again.rows.length, 0);
});

test('an added folder is read by the fork folders inside it, or as Pi when it has none', async (t) => {
  const home = tempHome(t);
  const work = join(home, 'work-home');
  const bare = join(home, 'bare');
  write(join(work, '.omp', 'agent', 'sessions', '--fixture--', 'a.jsonl'), [header('work-omp'), reply('w1')]);
  write(join(bare, 'b.jsonl'), [header('bare-pi'), reply('w2')]);

  const { rows } = await run(home, {}, [
    { source: 'pi', path: work, label: 'work' },
    { source: 'pi', path: bare, label: null },
    { source: 'qwen', path: bare, label: 'other' },
  ]);
  assert.deepEqual(rows.map((row) => [row.client, row.session, row.account]), [['OMP', 'work-omp', 'work'], ['Pi', 'bare-pi', null]]);
});

test('Pi honours PI_CODING_AGENT_DIR', async (t) => {
  const home = tempHome(t);
  const moved = join(home, 'elsewhere', 'agent');
  write(join(moved, 'sessions', '--fixture--', 'moved.jsonl'), [header('moved-session'), reply('m-1')]);
  const rows = [];
  const summary = await importPi({ home, env: { PI_CODING_AGENT_DIR: moved }, state: {}, commit: async (batch) => rows.push(...batch.rows) });
  assert.deepEqual(summary.roots, [join(moved, 'sessions')]);
  assert.deepEqual(rows.map((row) => [row.client, row.session, row.input]), [['Pi', 'moved-session', 130]]);
});
