'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importCodebuff } = require('../desktop/importers/codebuff.cjs');

// Synthetic messages shaped like Codebuff's ChatMessage.
const message = (id, variant, credits, timestamp = '2026-11-30T10:00:00.000Z') => ({ id, variant, content: 'fixture', timestamp, ...(credits === undefined ? {} : { credits }) });

function writeChat(base, project, chat, messages) {
  const dir = join(base, 'projects', project, 'chats', chat);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(dir, 'chat-messages.json'), JSON.stringify(messages));
  return join(dir, 'chat-messages.json');
}

async function run(home, state = {}, env = {}) {
  const rows = [];
  const summary = await importCodebuff({ home, env, platform: 'darwin', state, commit: async (batch) => {
    rows.push(...batch.rows);
    Object.assign(state, batch.states);
  } });
  return { rows, state, summary };
}

test('Codebuff turns map credits per finished ai message across channels', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-codebuff-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  const chat = '2026-11-30T10-00-00.000Z';
  const file = writeChat(join(home, '.config', 'manicode'), 'cb-app', chat, [
    message('m1', 'user'), message('m2', 'ai', 12.5), message('m3', 'agent', 4), message('m4', 'ai'), message('m5', 'ai', 3, 'never'),
  ]);
  writeChat(join(home, '.config', 'manicode-dev'), 'cb-app', chat, [message('m2', 'ai', 2)]);
  const first = await run(home);
  assert.deepEqual(first.rows.map((row) => [row.extId, row.session, row.project, row.knownCost, row.input, row.output, row.model]), [
    [`codebuff:manicode/cb-app/${chat}:m2`, `manicode/cb-app/${chat}`, 'cb-app', 0.125, null, null, null],
    [`codebuff:manicode-dev/cb-app/${chat}:m2`, `manicode-dev/cb-app/${chat}`, 'cb-app', 0.02, null, null, null],
  ]);
  assert.equal(first.summary.skipped, 1);
  assert.equal((await run(home, first.state)).rows.length, 0);
  // The file is rewritten whole, and turns already read keep their ids.
  const messages = JSON.parse(fs.readFileSync(file, 'utf8'));
  messages.push(message('m6', 'ai', 1));
  fs.writeFileSync(file, JSON.stringify(messages));
  const later = await run(home, first.state);
  assert.deepEqual(later.rows.map((row) => row.extId), [`codebuff:manicode/cb-app/${chat}:m2`, `codebuff:manicode/cb-app/${chat}:m6`]);
});

test('FREEBUFF_CONFIG_DIR replaces the default channels', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-codebuff-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  writeChat(join(home, '.config', 'manicode'), 'skipped', 'c1', [message('m1', 'ai', 1)]);
  writeChat(join(home, 'custom'), 'cb-app', 'c2', [message('m1', 'ai', 1)]);
  const { rows } = await run(home, {}, { FREEBUFF_CONFIG_DIR: join(home, 'custom') });
  assert.deepEqual(rows.map((row) => row.session), ['custom/cb-app/c2']);
});
