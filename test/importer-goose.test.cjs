'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { importGoose } = require('../desktop/importers/goose.cjs');

// Columns as the CodeBurn and tokscale goose parsers read them.
function makeDb(dir, sessions) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'sessions.db'));
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, name TEXT, working_dir TEXT, created_at TIMESTAMP, updated_at TIMESTAMP,
    accumulated_input_tokens INTEGER, accumulated_output_tokens INTEGER, provider_name TEXT, model_config_json TEXT)`);
  const insert = db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?)');
  for (const s of sessions) insert.run(...s);
  db.close();
  return path.join(dir, 'sessions.db');
}

async function run(home, { platform = 'darwin', env = {}, state = {} } = {}) {
  const rows = [];
  const states = { ...state };
  const summary = await importGoose({
    home, env, platform, state, extra: [],
    commit: ({ rows: batch, states: saved }) => { rows.push(...batch); Object.assign(states, saved); },
  });
  return { rows, states, summary };
}

let home;
test.beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'uh-goose-')); });
test.afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

test('reads session totals on macOS and adds only growth later', async () => {
  const file = makeDb(path.join(home, '.local', 'share', 'goose', 'sessions'), [
    ['g1', 't', '/w/app', '2026-10-01 23:30:00', '2026-10-01 23:40:00', 100, 20, 'openai', '{"model_name":"gpt-5.4"}'],
    ['g2', 'empty', '/w/app', '2026-10-02 08:00:00', '2026-10-02 08:00:00', 0, 0, 'openai', '{"model_name":"gpt-5.4"}'],
  ]);
  makeDb(path.join(home, 'Library', 'Application Support', 'goose', 'sessions'), [
    ['g3', 't', null, '2026-10-03 10:00:00', '2026-10-03 10:00:00', 7, 3, 'anthropic', '{"model_name":"claude-sonnet-4"}'],
  ]);
  const first = await run(home);
  assert.strictEqual(first.summary.found, true);
  assert.deepStrictEqual(first.rows.map((row) => row.extId), ['goose:g1', 'goose:g3']);
  const g1 = first.rows[0];
  assert.deepStrictEqual(
    [g1.at, g1.model, g1.provider, g1.project, g1.session, g1.input, g1.cached, g1.output, g1.knownCost, g1.granularity],
    ['2026-10-01T23:30:00.000Z', 'gpt-5.4', 'openai', 'app', 'g1', 100, 0, 20, null, 'session'],
  );

  const again = await run(home, { state: first.states });
  assert.strictEqual(again.rows.length, 0);

  const db = new DatabaseSync(file);
  db.exec("UPDATE sessions SET accumulated_input_tokens = 250, accumulated_output_tokens = 30, updated_at = '2026-10-02 01:00:00' WHERE id = 'g1'");
  db.close();
  const grown = await run(home, { state: again.states });
  assert.deepStrictEqual(grown.rows.map((row) => [row.extId, row.at, row.input, row.output]),
    [['goose:g1:120', '2026-10-02T01:00:00.000Z', 150, 10]]);
});

test('reads the Windows roaming folder and GOOSE_PATH_ROOT', async () => {
  makeDb(path.join(home, 'AppData', 'Roaming', 'Block', 'goose', 'data', 'sessions'),
    [['w1', 't', null, '2026-10-01 10:00:00', '2026-10-01 10:00:00', 5, 1, 'openai', '{"model_name":"gpt-5"}']]);
  assert.deepStrictEqual((await run(home, { platform: 'win32' })).rows.map((row) => row.extId), ['goose:w1']);
  const root = path.join(home, 'custom');
  makeDb(path.join(root, 'data', 'sessions'), [['c1', 't', null, '2026-10-01 10:00:00', '2026-10-01 10:00:00', 5, 1, null, null]]);
  const custom = await run(home, { platform: 'linux', env: { GOOSE_PATH_ROOT: root } });
  assert.deepStrictEqual(custom.rows.map((row) => [row.extId, row.model]), [['goose:c1', null]]);
});

// Goose 1.61 schema: input is the whole prompt and the cache columns are parts of it (oi-kit-provider-types token_usage.rs).
test('reads the cache split of current Goose builds', async () => {
  const dir = path.join(home, '.local', 'share', 'goose', 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'sessions.db');
  let db = new DatabaseSync(file);
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, working_dir TEXT, created_at TIMESTAMP, updated_at TIMESTAMP,
    accumulated_input_tokens INTEGER, accumulated_output_tokens INTEGER, accumulated_cache_read_tokens INTEGER,
    accumulated_cache_write_tokens INTEGER, provider_name TEXT, model_config_json TEXT)`);
  db.exec(`INSERT INTO sessions VALUES ('c1', '/w/app', '2026-11-01 10:00:00', '2026-11-01 10:05:00', 1000, 50, 700, 200, 'anthropic', '{"model_name":"claude-sonnet-4-5"}'),
    ('old', '/w/app', '2026-11-01 09:00:00', '2026-11-01 09:05:00', 900, 40, 600, 0, 'anthropic', '{"model_name":"claude-sonnet-4-5"}')`);
  db.close();
  // A state saved before the cache columns were read holds input and output only.
  const first = await run(home, { state: { [`goose:${file}`]: { seen: { old: [900, 40] } } } });
  assert.deepStrictEqual(first.rows.map((row) => [row.extId, row.input, row.cached, row.cacheWrite, row.output]), [['goose:c1', 1000, 700, 200, 50]]);

  db = new DatabaseSync(file);
  db.exec(`UPDATE sessions SET accumulated_input_tokens = accumulated_input_tokens + 500, accumulated_output_tokens = accumulated_output_tokens + 10,
    accumulated_cache_read_tokens = accumulated_cache_read_tokens + 400, updated_at = '2026-11-01 11:00:00'`);
  db.close();
  const grown = await run(home, { state: first.states });
  assert.deepStrictEqual(grown.rows.map((row) => [row.extId, row.input, row.cached, row.cacheWrite, row.output]),
    [['goose:c1:1050', 500, 400, 0, 10], ['goose:old:940', 500, 400, 0, 10]]);
});
