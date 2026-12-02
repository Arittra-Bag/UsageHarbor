'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importCommandCode } = require('../desktop/importers/command-code.cjs');

// Synthetic lines in Command Code's session format v3.
const header = { type: 'session', version: 3, id: 'fixture-session', timestamp: '2026-11-30T10:00:00.000Z', cwd: '/fixture/work/cc-app' };
const user = (id) => ({ type: 'message', id, parentId: null, timestamp: '2026-11-30T10:00:01.000Z', message: { role: 'user', content: 'fixture', meta: { messageId: `uuid-${id}` } } });
const reply = (id, usage, extra = {}) => ({
  type: 'message', id, parentId: null, timestamp: '2026-11-30T10:00:02.000Z',
  message: { role: 'assistant', content: [{ type: 'text', text: 'fixture' }], meta: { messageId: `uuid-${id}` } }, usage, model: 'fixture-vendor/fixture-model', ...extra,
});
const lines = (items) => items.map((item) => JSON.stringify(item) + '\n').join('');

async function run(home, state = {}) {
  const rows = [];
  const summary = await importCommandCode({ home, env: {}, platform: 'darwin', state, commit: async (batch) => {
    rows.push(...batch.rows);
    Object.assign(state, batch.states);
  } });
  return { rows, state, summary };
}

test('Command Code assistant lines map usage per call and are read incrementally', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-command-code-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  const dir = join(home, '.commandcode', 'projects', '-fixture-work-cc-app');
  fs.mkdirSync(dir, { recursive: true });
  const file = join(dir, 'fixture-session.jsonl');
  fs.writeFileSync(file, lines([
    header, user('u1'),
    reply('a1', { inputTokens: 1000, outputTokens: 50, cacheReadTokens: 600, cacheWriteTokens: 100, costUsd: 0.004 }),
    reply('a2', { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 }),
    reply('a3', { inputTokens: 200, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 }, { model: undefined }),
    reply('bad', { inputTokens: 1, outputTokens: 1 }, { timestamp: 'never' }),
  ]));
  // A fork copies the parent's lines, and sidecars hold no usage.
  fs.writeFileSync(join(dir, 'fixture-fork.jsonl'), lines([{ ...header, id: 'fixture-fork' }, reply('a1', { inputTokens: 1000, outputTokens: 50, cacheReadTokens: 600 })]));
  fs.writeFileSync(join(dir, 'fixture-session.prompts.jsonl'), lines([reply('side', { inputTokens: 9, outputTokens: 9 })]));
  const first = await run(home);
  assert.deepEqual(first.rows.map((row) => [row.extId, row.session, row.input, row.cached, row.cacheWrite, row.output, row.knownCost]), [
    ['command-code:uuid-a1', 'fixture-fork', 1000, 600, 0, 50, null],
    ['command-code:uuid-a1', 'fixture-session', 1100, 600, 100, 50, 0.004],
    // A reported cost of 0 is unknown, so the row is priced like any other.
    ['command-code:uuid-a3', 'fixture-session', 200, 0, 0, 5, null],
  ]);
  assert.deepEqual([first.rows[1].provider, first.rows[1].model, first.rows[1].project, first.rows[1].client, first.rows[2].model],
    ['fixture-vendor', 'fixture-vendor/fixture-model', 'cc-app', 'Command Code', null]);
  assert.equal(first.summary.skipped, 1);
  assert.equal((await run(home, first.state)).rows.length, 0);
  fs.appendFileSync(file, lines([reply('a4', { inputTokens: 10, outputTokens: 1 })]));
  const later = await run(home, first.state);
  assert.deepEqual(later.rows.map((row) => [row.extId, row.session, row.project]), [['command-code:uuid-a4', 'fixture-session', 'cc-app']]);
});
