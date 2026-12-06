'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SOURCES } = require('../desktop/sources.cjs');
const { createImporter } = require('../desktop/importers/index.cjs');

test('every listed source has an importer that runs cleanly on an empty home', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'uh-sources-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const { sources } = await createImporter({ home, env: {}, platform: 'darwin', commit: () => {} }).runOnce();
  assert.deepEqual(sources.map((source) => source.id), SOURCES.map((source) => source.id));
  for (const source of sources) assert.equal(source.error ?? null, null, `${source.id}: ${source.error}`);
});

test('ids, names and read-position prefixes are unique and never shadow each other', () => {
  for (const key of ['id', 'name', 'prefix']) assert.equal(new Set(SOURCES.map((source) => source[key])).size, SOURCES.length, key);
  for (const a of SOURCES) for (const b of SOURCES) if (a !== b) assert.ok(!b.prefix.startsWith(a.prefix), `${a.id} shadows ${b.id}`);
});

test('limit providers map to known sources', () => {
  const { LIMIT_SOURCES } = require('../desktop/sources.cjs');
  assert.deepEqual(LIMIT_SOURCES, { claude: 'claude-code', codex: 'codex', copilot: 'copilot' });
  for (const source of Object.values(LIMIT_SOURCES)) assert.ok(SOURCES.some(item => item.id === source));
});
