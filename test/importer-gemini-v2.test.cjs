'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importGemini } = require('../desktop/importers/gemini.cjs');

// Every fixture below is synthetic.
const at = (minute) => `2026-12-01T10:${String(minute).padStart(2, '0')}:00.000Z`;
const tokens = { input: 100, output: 20, cached: 40, thoughts: 5, tool: 0, total: 125 };
const reply = (id, extra = {}) => ({ id, timestamp: at(1), type: 'gemini', content: 'fixture', model: 'fixture-gemini', tokens, ...extra });

function write(file, lines) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, lines.map((line) => JSON.stringify(line) + '\n').join(''));
}

async function run(home, env, state = {}) {
  const rows = [];
  const summary = await importGemini({
    home, env, platform: 'darwin', state,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { rows, state, summary };
}

for (const [name, base] of [['the home folder', (home) => home], ['GEMINI_CLI_HOME', (home) => join(home, 'custom')]]) {
  test(`Gemini CLI subagent chats under ${name} are read once as subagent rows`, async (t) => {
    const home = fs.mkdtempSync(join(tmpdir(), 'harbor-gemini-'));
    t.after(() => fs.rmSync(home, { force: true, recursive: true }));
    const env = name === 'GEMINI_CLI_HOME' ? { GEMINI_CLI_HOME: base(home) } : {};
    const chats = join(base(home), '.gemini', 'tmp', 'fixture-app', 'chats');
    write(join(chats, 'session-2026-12-01T10-00-parent00.jsonl'), [
      { sessionId: 'parent0000', projectHash: 'f'.repeat(64), startTime: at(0), kind: 'main' },
      reply('m1'),
    ]);
    const sub = join(chats, 'parent0000', 'sub0000.jsonl');
    write(sub, [
      { sessionId: 'sub0000', projectHash: 'f'.repeat(64), startTime: at(0), kind: 'subagent', directories: ['/fixture/app'] },
      reply('s1', { tokens: undefined }),
      reply('s1'),
      { $set: { messages: [reply('s1')] } },
    ]);
    // Tool outputs and other files outside chats are never chats.
    write(join(base(home), '.gemini', 'tmp', 'fixture-app', 'tool-outputs', 'parent0000', 'x.jsonl'), [reply('t1')]);

    const first = await run(home, env);
    first.rows.sort((a, b) => a.extId.localeCompare(b.extId));
    assert.deepEqual(first.rows.map((row) => [row.extId, row.session, row.agent, row.project]), [
      ['gemini:parent0000:m1', 'parent0000', null, 'fixture-app'],
      ['gemini:sub0000:s1', 'sub0000', 'subagent', 'fixture-app'],
    ]);
    const row = first.rows[1];
    assert.equal(row.model, 'fixture-gemini');
    assert.deepEqual([row.input, row.cached, row.output, row.reasoning], [100, 40, 25, 5]);
    assert.equal(new Set(first.rows.map((r) => r.extId)).size, first.rows.length);

    const again = await run(home, env, first.state);
    assert.equal(again.rows.length, 0);
    fs.appendFileSync(sub, JSON.stringify(reply('s2')) + '\n');
    const third = await run(home, env, first.state);
    assert.deepEqual(third.rows.map((r) => [r.extId, r.agent]), [['gemini:sub0000:s2', 'subagent']]);
  });
}
