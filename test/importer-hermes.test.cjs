'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { importHermes } = require('../desktop/importers/hermes.cjs');

// Columns as the CodeBurn and ccusage hermes parsers read them.
function makeDb(file, sessions) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, model TEXT, cwd TEXT, billing_provider TEXT, started_at REAL,
    ended_at REAL, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
    reasoning_tokens INTEGER, estimated_cost_usd REAL, actual_cost_usd REAL);
    CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, timestamp REAL);`);
  const insert = db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  for (const s of sessions) insert.run(...s);
  db.close();
}

async function run(home, { platform = 'darwin', env = {}, state = {} } = {}) {
  const rows = [];
  const states = { ...state };
  const summary = await importHermes({
    home, env, platform, state, extra: [],
    commit: ({ rows: batch, states: saved }) => { rows.push(...batch); Object.assign(states, saved); },
  });
  return { rows, states, summary };
}

let home;
test.beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'uh-hermes-')); });
test.afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

test('reads session totals from the default and profile databases and adds only growth later', async () => {
  const file = path.join(home, '.hermes', 'state.db');
  makeDb(file, [['s1', 'cli', 'claude-sonnet-4', '/w/app', 'anthropic', 1796000000, null, 1200, 300, 50, 20, 10, 0.12, 0.34]]);
  makeDb(path.join(home, '.hermes', 'profiles', 'coder', 'state.db'),
    [['s2', 'telegram', 'gpt-5', null, null, 1796000100, 1796000200, 100, 40, 0, 0, 0, null, null]]);
  const first = await run(home);
  assert.strictEqual(first.summary.found, true);
  assert.strictEqual(first.rows.length, 2);
  assert.deepStrictEqual(new Set(first.rows.map((row) => row.extId)), new Set(['hermes:s1', 'hermes:s2']));
  const s1 = first.rows.find((row) => row.session === 's1');
  assert.deepStrictEqual(
    [s1.at, s1.model, s1.provider, s1.project, s1.input, s1.cached, s1.cacheWrite, s1.output, s1.reasoning, s1.knownCost, s1.via, s1.granularity],
    [new Date(1796000000000).toISOString(), 'claude-sonnet-4', 'anthropic', 'app', 1270, 50, 20, 300, 10, 0.34, 'cli', 'session'],
  );

  const again = await run(home, { state: first.states });
  assert.strictEqual(again.rows.length, 0);

  const db = new DatabaseSync(file);
  db.exec("UPDATE sessions SET input_tokens = 1500, output_tokens = 400, actual_cost_usd = 0.5 WHERE id = 's1'");
  db.exec("INSERT INTO messages (session_id, role, timestamp) VALUES ('s1', 'assistant', 1796000500)");
  db.close();
  const grown = await run(home, { state: again.states });
  assert.strictEqual(grown.rows.length, 1);
  const step = grown.rows[0];
  assert.deepStrictEqual([step.extId, step.at, step.input, step.cached, step.output], ['hermes:s1:1570', new Date(1796000500000).toISOString(), 300, 0, 100]);
  assert.ok(Math.abs(step.knownCost - 0.16) < 1e-9);

  // A lost state gives the first id again, which the ledger already holds.
  const lost = await run(home);
  assert.deepStrictEqual(lost.rows.map((row) => row.extId).sort(), ['hermes:s1', 'hermes:s2']);
});

test('uses HERMES_HOME and the Windows local app data folder', async () => {
  makeDb(path.join(home, 'AppData', 'Local', 'hermes', 'state.db'), [['w1', 'cli', 'gpt-5', null, null, 1796000000, null, 10, 5, 0, 0, 0, null, null]]);
  const windows = await run(home, { platform: 'win32' });
  assert.deepStrictEqual(windows.rows.map((row) => row.extId), ['hermes:w1']);
  const custom = await run(home, { env: { HERMES_HOME: path.join(home, 'AppData', 'Local', 'hermes') } });
  assert.strictEqual(custom.rows.length, 1);
  assert.strictEqual((await run(home)).summary.found, false);
});

test('never reports more reasoning than output', async () => {
  // Seen in a real Hermes 0.23 database: a provider reported more reasoning tokens than the output it billed.
  makeDb(path.join(home, '.hermes', 'state.db'), [['s-odd', 'cli', 'fixture-model', '/fixture/app', 'fixture', 1796000000, 1796000100, 500, 40, 0, 0, 65, null, null]]);
  const { rows } = await run(home);
  assert.deepStrictEqual([rows[0].output, rows[0].reasoning], [40, 40]);
});
