'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importMux } = require('../desktop/importers/mux.cjs');

// Every fixture below is synthetic.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-mux-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

function write(file, lines) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, lines.map((line) => JSON.stringify(line) + '\n').join(''));
}

const user = (id) => ({ id, role: 'user', parts: [{ type: 'text', text: 'fixture' }], metadata: { timestamp: 1796000000000 } });
const assistant = (id, model, usage, extra = {}) => ({
  id, role: 'assistant', parts: [{ type: 'text', text: 'done' }],
  metadata: { model, timestamp: 1796000060000, usage, ...extra },
});

async function run(options) {
  const rows = [];
  const state = options.state || {};
  const summary = await importMux({
    env: {}, platform: 'darwin', extra: [], ...options, state,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { rows, state, summary };
}

function fixture(root) {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(join(root, 'config.json'), JSON.stringify({ projects: [['/fixture/work/harbor', { workspaces: [{ id: 'ws-1' }] }]] }));
  write(join(root, 'sessions', 'ws-1', 'chat.jsonl'), [
    user('u-1'),
    assistant('a-1', 'anthropic:fixture-claude', { inputTokens: 1000, outputTokens: 50, reasoningTokens: 20, cachedInputTokens: 600 },
      { providerMetadata: { anthropic: { cacheCreationInputTokens: 300 } } }),
    assistant('a-2', 'openai:fixture-gpt', { inputTokens: 0, outputTokens: 0 }),
  ]);
  write(join(root, 'sessions', 'ws-1', 'subagent-transcripts', 'task-1', 'chat.jsonl'), [
    assistant('a-1', 'openai:fixture-gpt', { inputTokens: 200, outputTokens: 10, cachedInputTokens: 100 }),
  ]);
  fs.writeFileSync(join(root, 'sessions', 'ws-1', 'session-usage.json'), '{"byModel":{}}');
}

test('Mux reads workspace and sub-agent chat.jsonl, keeps inclusive totals and resumes', async (t) => {
  const home = tempHome(t);
  fixture(join(home, '.mux'));
  const { rows, state, summary } = await run({ home });
  assert.equal(summary.found, true);
  assert.equal(rows.length, 2);
  const [main, sub] = rows.sort((a, b) => a.agent.localeCompare(b.agent));
  assert.deepEqual(
    [main.extId, main.provider, main.model, main.session, main.project, main.input, main.cached, main.cacheWrite, main.output, main.reasoning],
    ['mux:ws-1:a-1', 'anthropic', 'fixture-claude', 'ws-1', 'harbor', 1000, 600, 300, 50, 20],
  );
  assert.equal(main.at, new Date(1796000060000).toISOString());
  assert.deepEqual([sub.extId, sub.agent, sub.session, sub.project, sub.model, sub.input, sub.cached], ['mux:task-1:a-1', 'subagent', 'task-1', 'harbor', 'fixture-gpt', 200, 100]);
  assert.equal(new Set(rows.map((row) => row.extId)).size, rows.length);
  assert.equal((await run({ home, state })).rows.length, 0);
});

test('Mux honours MUX_ROOT', async (t) => {
  const home = tempHome(t);
  const root = join(home, 'elsewhere', 'mux');
  fixture(root);
  const { rows } = await run({ home, env: { MUX_ROOT: root }, platform: 'linux' });
  assert.equal(rows.length, 2);
});

test('Mux reads a hostile project path in linear time', async (t) => {
  const home = tempHome(t);
  const root = join(home, '.mux');
  fixture(root);
  fs.writeFileSync(join(root, 'config.json'), JSON.stringify({ projects: [[`/fixture/harbor${'/'.repeat(200000)}x${'\\/'.repeat(5)}`, { workspaces: [{ id: 'ws-1' }] }]] }));
  const began = Date.now();
  const { rows } = await run({ home });
  assert.ok(Date.now() - began < 1000);
  assert.equal(rows[0].project, 'x');
});

// Mux 0.32 ships as Xum: ~/.xum is the home, XUM_ROOT the override, and ~/.mux may stay as a link to the new folder.
test('Mux reads the renamed ~/.xum home once and honours XUM_ROOT', async (t) => {
  const home = tempHome(t);
  fixture(join(home, '.xum'));
  fs.symlinkSync(join(home, '.xum'), join(home, '.mux'), 'junction');
  const { rows, summary } = await run({ home });
  assert.equal(summary.found, true);
  assert.equal(summary.files, 2);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].project, 'harbor');

  const root = join(home, 'elsewhere', 'xum');
  fixture(root);
  const moved = await run({ home, env: { XUM_ROOT: root, MUX_ROOT: join(home, 'nowhere') } });
  assert.deepEqual(moved.summary.roots, [join(root, 'sessions')]);
  assert.equal(moved.rows.length, 2);
});
