'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { importZed } = require('../desktop/importers/zed.cjs');

// Every fixture below is synthetic.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-zed-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

function threadsDb(dir, columns = ', parent_id TEXT, folder_paths TEXT, folder_paths_order TEXT, created_at TEXT') {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'threads.db'));
  db.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, summary TEXT NOT NULL, updated_at TEXT NOT NULL, data_type TEXT NOT NULL,
    data BLOB NOT NULL${columns})`);
  return db;
}

const thread = (usage, extra = {}) => JSON.stringify({
  title: 'fixture', messages: [], updated_at: '2026-11-01T10:00:00Z', cumulative_token_usage: usage,
  request_token_usage: { 'fixture-user-message': { input_tokens: 1 } }, model: { provider: 'zed.dev', model: 'fixture-model' }, ...extra,
});
const zstd = (json) => zlib.zstdCompressSync(Buffer.from(json));
const usage = (input, output, read, write) => ({
  input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write,
});

async function run(options, state = {}) {
  const batches = [];
  const summary = await importZed({
    env: {}, platform: 'darwin', extra: [], ...options, state,
    commit: async (batch) => {
      batches.push(batch);
      Object.assign(state, batch.states);
    },
  });
  return { summary, rows: batches.flatMap((batch) => batch.rows), state };
}

test('Zed reads thread totals read only and later runs add only what each thread grew by', async (t) => {
  const home = tempHome(t);
  const dir = join(home, 'Library', 'Application Support', 'Zed', 'threads');
  const db = threadsDb(dir);
  const insert = db.prepare('INSERT INTO threads (id, summary, updated_at, data_type, data, parent_id, folder_paths) VALUES (?, ?, ?, ?, ?, ?, ?)');
  insert.run('thread-a', 'a', '2026-11-01T10:00:00+00:00', 'zstd', zstd(thread(usage(100, 20, 1000, 250))), null, '/fixture/zed-app\n/fixture/other');
  insert.run('thread-b', 'b', '2026-11-01T11:00:00.5+00:00', 'json', Buffer.from(thread({ input_tokens: 7, output_tokens: 3 }, { model: null })), 'thread-a', null);
  insert.run('thread-c', 'c', '2026-11-01T12:00:00+00:00', 'zstd', zstd(thread(usage(500, 50, 0, 0), { imported: true })), null, null);
  insert.run('thread-d', 'd', '2026-11-01T13:00:00+00:00', 'zstd', zstd(thread({})), null, null);
  insert.run('thread-e', 'e', '2026-11-01T14:00:00+00:00', 'zstd', Buffer.from('not zstd'), null, null);
  insert.run('thread-f', 'f', '2026-11-01T15:00:00+00:00', 'lz4', zstd(thread(usage(1, 1, 1, 1))), null, null);
  db.close();
  const file = join(dir, 'threads.db');
  fs.chmodSync(file, 0o444);
  const bytes = fs.readFileSync(file);

  const first = await run({ home });
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.deepEqual(first.rows.map((row) => row.extId), ['zed:thread-a:0.0.0.0', 'zed:thread-b:0.0.0.0']);
  assert.deepEqual({ ...first.rows[0] }, {
    source: 'zed', extId: 'zed:thread-a:0.0.0.0', at: '2026-11-01T10:00:00.000Z', provider: 'zed.dev', model: 'fixture-model',
    client: 'Zed', project: 'zed-app', branch: null, session: 'thread-a', endpoint: 'zed', status: 200, milliseconds: null,
    input: 1350, cached: 1000, cacheWrite: 250, cacheWrite1h: 0, output: 20, reasoning: null, speed: null, geo: null, keyHint: null,
    knownCost: null, agent: 'main', granularity: 'session', account: null,
  });
  const b = first.rows[1];
  assert.deepEqual([b.provider, b.model, b.project, b.agent, b.input, b.output], ['zed', null, null, 'subagent', 7, 3]);
  assert.deepEqual({ ...first.summary, keys: null }, {
    id: 'zed', name: 'Zed', found: true, roots: [file], files: 1, rows: 2, bytes: 0, lastAt: '2026-11-01T11:00:00.500Z', error: null,
    skipped: 2, keys: null,
  });
  assert.deepEqual(first.summary.keys, [`zed:${file}`]);
  assert.deepEqual(first.state[`zed:${file}`].threads['thread-a'], ['2026-11-01T10:00:00+00:00', 100, 20, 1000, 250]);

  const quiet = await run({ home }, first.state);
  assert.equal(quiet.rows.length, 0);

  fs.chmodSync(file, 0o644);
  const writer = new DatabaseSync(file);
  const update = writer.prepare('UPDATE threads SET updated_at = ?, data = ? WHERE id = ?');
  update.run('2026-11-02T09:00:00+00:00', zstd(thread(usage(160, 30, 3000, 250), { model: { provider: 'anthropic', model: 'fixture-next' } })), 'thread-a');
  update.run('2026-11-02T09:30:00+00:00', zstd(thread(usage(540, 60, 0, 0), { imported: true })), 'thread-c');
  writer.prepare('DELETE FROM threads WHERE id = ?').run('thread-b');
  writer.close();
  const later = await run({ home }, quiet.state);
  assert.deepEqual(later.rows.map((row) => [row.extId, row.at, row.model, row.input, row.cached, row.cacheWrite, row.output]), [
    ['zed:thread-a:100.20.1000.250', '2026-11-02T09:00:00.000Z', 'fixture-next', 2060, 2000, 0, 10],
    ['zed:thread-c:500.50.0.0', '2026-11-02T09:30:00.000Z', 'fixture-model', 40, 0, 0, 10],
  ]);
  assert.equal('thread-b' in later.state[`zed:${file}`].threads, false);
  assert.equal(new Set([...first.rows, ...later.rows].map((row) => row.extId)).size, 4);

  // A quick run that names other files leaves the database alone.
  const other = await run({ home, only: [join(home, 'elsewhere.jsonl')] }, later.state);
  assert.deepEqual([other.summary.found, other.summary.files, other.rows.length], [true, 0, 0]);
});

test('Zed finds the Linux, Windows and extra folder databases and reads one without the newer columns', async (t) => {
  const home = tempHome(t);
  const stores = [
    [join(home, 'xdg', 'zed', 'threads'), { home, platform: 'linux', env: { XDG_DATA_HOME: join(home, 'xdg') } }, null],
    [join(home, '.local', 'share', 'zed', 'threads'), { home, platform: 'linux' }, null],
    [join(home, 'AppData', 'Local', 'Zed', 'threads'), { home, platform: 'win32' }, null],
    [join(home, 'second', 'threads'), { home: join(home, 'none'), extra: [{ source: 'zed', path: join(home, 'second'), label: 'work' }] }, 'work'],
  ];
  for (const [dir, options, account] of stores) {
    const db = threadsDb(dir, '');
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?)').run('thread-old', 'old', '2026-11-01T10:00:00Z', 'zstd', zstd(thread(usage(5, 2, 0, 0))));
    db.close();
    const { rows, summary } = await run(options);
    assert.deepEqual(summary.roots, [join(dir, 'threads.db')]);
    assert.deepEqual(rows.map((row) => [row.extId, row.input, row.output, row.project, row.agent, row.account]),
      [['zed:thread-old:0.0.0.0', 5, 2, null, 'main', account]]);
  }
});

test('Zed reports a database it cannot read and a missing one as not found', async (t) => {
  const home = tempHome(t);
  assert.equal((await run({ home })).summary.found, false);
  const dir = join(home, 'Library', 'Application Support', 'Zed', 'threads');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(dir, 'threads.db'), 'not a database');
  const { summary, rows } = await run({ home });
  assert.deepEqual([summary.found, summary.error, rows.length], [true, 'Could not read the Zed threads database.', 0]);
});

test('Zed never counts a thread twice after its read position is forgotten', async (t) => {
  const home = tempHome(t);
  const dir = join(home, 'Library', 'Application Support', 'Zed', 'threads');
  const db = threadsDb(dir);
  db.prepare('INSERT INTO threads (id, summary, updated_at, data_type, data) VALUES (?, ?, ?, ?, ?)')
    .run('thread-lost', 'lost', '2026-11-01T10:00:00Z', 'zstd', zstd(thread(usage(1000, 0, 0, 0))));
  const first = await run({ home });
  // The database was missing for one full read, so its state is gone when it comes back grown.
  const update = db.prepare('UPDATE threads SET updated_at = ?, data = ? WHERE id = ?');
  update.run('2026-11-02T10:00:00Z', zstd(thread(usage(1500, 0, 0, 0))), 'thread-lost');
  const back = await run({ home });
  // The ledger keeps the first row of an id, so the same id again adds nothing.
  assert.deepEqual(back.rows.map((row) => row.extId), first.rows.map((row) => row.extId));
  update.run('2026-11-03T10:00:00Z', zstd(thread(usage(2000, 0, 0, 0))), 'thread-lost');
  db.close();
  const grown = await run({ home }, back.state);
  assert.deepEqual(grown.rows.map((row) => row.input), [500]);
  assert.equal(first.rows.some((row) => row.extId === grown.rows[0].extId), false);
});
