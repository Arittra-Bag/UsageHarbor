'use strict';

// Login files and keys must never be read or passed on, whatever folder the person adds.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { importAmp } = require('../desktop/importers/amp.cjs');
const { importAugment } = require('../desktop/importers/augment.cjs');
const { childEnv } = require('../desktop/codex-check.cjs');

function folderWith(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uh-privacy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  return dir;
}

async function run(importer, source, dir, home) {
  const rows = [];
  const summary = await importer({ home, env: {}, platform: 'darwin', state: {}, extra: [{ source, path: dir, label: 'added' }],
    commit: ({ rows: batch = [] }) => { rows.push(...batch); } });
  return { rows, summary };
}

test('an added Amp folder without threads never reads its secrets file', async (t) => {
  const dir = folderWith(t, { 'secrets.json': JSON.stringify({ apiKey: 'FAKE-KEY' }) });
  const { rows, summary } = await run(importAmp, 'amp', dir, folderWith(t, {}));
  assert.equal(rows.length, 0);
  assert.equal(summary.files, 0);
});

test('an added Augment folder never reads its session.json login file', async (t) => {
  const dir = folderWith(t, { 'session.json': JSON.stringify({ accessToken: 'FAKE-TOKEN' }) });
  const { rows, summary } = await run(importAugment, 'augment', dir, folderWith(t, {}));
  assert.equal(rows.length, 0);
  assert.equal(summary.files, 0);
});

test('the Codex check never passes the app admin key to the child', () => {
  process.env.OPENAI_ADMIN_KEY = 'FAKE-ADMIN';
  try {
    assert.equal(childEnv('/tmp/codex-home').OPENAI_ADMIN_KEY, undefined);
    assert.equal(childEnv('/tmp/codex-home').CODEX_HOME, '/tmp/codex-home');
  } finally {
    delete process.env.OPENAI_ADMIN_KEY;
  }
});
