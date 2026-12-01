'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importMuse } = require('../desktop/importers/muse.cjs');

// Synthetic records in the shape of tokscale's muse.rs and T3 Code's usage.ts fixtures.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-muse-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

function write(file, lines) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, lines.map((line) => JSON.stringify(line) + '\n').join(''));
}

const envelope = (session, sequence, payloadType, payload, extra = {}) => ({
  schema_version: 1, stream: { kind: 'session', id: session }, sequence, recorded_at: 1789790455896395 + sequence,
  record_type: 'event', payload_type: payloadType, payload_schema_version: 1, payload, ...extra,
});
const metadata = (session) => envelope(session, 3, 'runtime.session.metadata',
  { kind: 'metadata', record: { workspace_root: '/fixture/harbor', provider_id: 'meta', model_id: 'fixture-muse' } });
const completed = (session, sequence, usage, extra) => envelope(session, sequence, 'runtime.session',
  { kind: 'run', event: { kind: 'model_completed', usage, duration_ms: 5819, model: 'fixture-muse' } }, extra);

async function run(home, env, state = {}) {
  const rows = [];
  const summary = await importMuse({
    home, env, platform: 'darwin', state,
    commit: async (batch) => { rows.push(...batch.rows); Object.assign(state, batch.states); },
  });
  return { summary, rows, state };
}

test('Muse Code model_completed records map to rows and resume from saved state', async (t) => {
  const home = tempHome(t);
  const dir = join(home, '.local', 'share', 'muse', 'sessions', '2026', '09', '18', 'sess-a');
  write(join(dir, 'session.jsonl'), [
    metadata('sess-a'),
    envelope('sess-a', 4, 'runtime.session', { kind: 'run', event: { kind: 'tool_started' } }),
    completed('sess-a', 5, { input_tokens: 26964, output_tokens: 379, cached_tokens: 5105, cache_write_tokens: 0, cache_read_tokens: 5105, reasoning_tokens: 278 }, { id: 'rec-1' }),
    completed('sess-a', 6, { input_tokens: 0, output_tokens: 0 }),
  ]);
  write(join(dir, 'subagent', 'child-1', 'session.jsonl'), [
    completed('child-1', 1, { input_tokens: 1847, output_tokens: 98, cached_tokens: 1792 }),
  ]);
  const first = await run(home, {});
  assert.equal(first.summary.found, true);
  assert.equal(first.rows.length, 2);
  const [main] = first.rows.filter((row) => row.agent === 'main');
  assert.deepEqual(
    { extId: main.extId, model: main.model, provider: main.provider, session: main.session, project: main.project, at: main.at },
    { extId: 'muse-code:rec-1', model: 'fixture-muse', provider: 'meta', session: 'sess-a', project: 'harbor', at: '2026-09-19T04:00:55.896Z' },
  );
  assert.deepEqual([main.input, main.cached, main.cacheWrite, main.output, main.reasoning, main.milliseconds], [26964, 5105, 0, 379, 278, 5819]);
  const child = first.rows.find((row) => row.agent === 'subagent');
  assert.deepEqual([child.session, child.input, child.cached, child.output, child.extId], ['child-1', 1847, 1792, 98, 'muse-code:child-1:#1']);
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, 2);
  assert.equal((await run(home, {}, first.state)).rows.length, 0);
});

test('Muse Code reads its folder from XDG_DATA_HOME', async (t) => {
  const home = tempHome(t);
  const data = join(home, 'xdg-data');
  write(join(data, 'muse', 'sessions', '2026', '09', '18', 'sess-b', 'session.jsonl'), [
    completed('sess-b', 2, { input_tokens: 100, output_tokens: 10, cache_read_tokens: 999, reasoning_tokens: 999 }),
  ]);
  const { rows } = await run(home, { XDG_DATA_HOME: data });
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].input, rows[0].cached, rows[0].output, rows[0].reasoning, rows[0].provider], [100, 100, 10, 10, 'meta']);
});
