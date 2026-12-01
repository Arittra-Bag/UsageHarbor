'use strict';
// The STANDALONE and CLI rows are copied from CodeBurn tests/fixtures/antigravity-standalone and antigravity-cli-current
// (https://github.com/getagentseal/codeburn), MIT License, Copyright (c) 2026 AgentSeal. The rest is synthetic.

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { importAntigravity } = require('../desktop/importers/antigravity.cjs');

// Placeholder model M16, no display name, no time. Row 0 lists steps 1 and 2, row 1 lists steps 3 and 4.
const STANDALONE = [
  '120201022214666978747572652d67656e65726174696f6e2d300a810318f807225508f80710cc6918b30230183a11666978747572652d6d6573736167652d30421c0a10782d666978747572652d6865616465721208726564616374656448ee0150455a12666978747572652d726573706f6e73652d304a1510ffffffffffffffffff015208088597012080e8075a08080710ece0e7fc0262070801108fb0ea498a01009a011267656d696e692d70726f2d64656661756c74a201140a0f6c6173745f737465705f696e646578120130a201230a0a6d6f64656c5f656e756d12154d4f44454c5f504c414345484f4c4445525f4d3136a201260a0d7472616a6563746f72795f69641215666978747572652d7472616a6563746f72795f6964a201200a0a726571756573745f69641212666978747572652d726571756573745f6964a201140a0b757365645f636c61756465120566616c7365a201210a18757365645f636c617564655f636f6e736572766174697665120566616c7365a2011e0a15757365645f6e6f6e5f67656d696e695f6d6f64656c120566616c7365',
  '120203042214666978747572652d67656e65726174696f6e2d310a810318f807225708f80710f82e18a201289e3f30183a11666978747572652d6d6573736167652d31421c0a10782d666978747572652d68656164657212087265646163746564486b50375a12666978747572652d726573706f6e73652d314a1510ffffffffffffffffff01520808f19b012080e8075a08080510afbafaac03620510ceccd6558a01009a011267656d696e692d70726f2d64656661756c74a201210a18757365645f636c617564655f636f6e736572766174697665120566616c7365a2011e0a15757365645f6e6f6e5f67656d696e695f6d6f64656c120566616c7365a201140a0f6c6173745f737465705f696e646578120132a201230a0a6d6f64656c5f656e756d12154d4f44454c5f504c414345484f4c4445525f4d3136a201260a0d7472616a6563746f72795f69641215666978747572652d7472616a6563746f72795f6964a201200a0a726571756573745f69641212666978747572652d726571756573745f6964a201140a0b757365645f636c61756465120566616c7365',
];
// Display name "Gemini 3.1 Pro (High)".
const CLI = '120202032213666978747572652d63757272656e742d636c690ace01222508f80710b9ec0118da05301848930550475a12666978747572652d726573706f6e73652d319a011267656d696e692d70726f2d64656661756c74a201230a0d7472616a6563746f72795f69641212666978747572652d7472616a6563746f7279a201140a0b757365645f636c61756465120566616c7365a201140a0f6c6173745f737465705f696e646578120132a201230a0a6d6f64656c5f656e756d12154d4f44454c5f504c414345484f4c4445525f4d3136aa011547656d696e6920332e312050726f20284869676829';
// Step metadata whose field 1 is Timestamp { 1791307489 s, 891504000 ns }.
const STEP = '0a0c08e1dd94d60610808b8da903';

function varint(n) {
  const out = [];
  for (; n > 0x7f; n = Math.floor(n / 128)) out.push((n & 0x7f) | 0x80);
  return [...out, n];
}
const num = (field, n) => [...varint(field * 8), ...varint(n)];
const len = (field, bytes) => [...varint(field * 8 + 2), ...varint(bytes.length), ...bytes];

function makeDb(file, rows, steps = {}) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE gen_metadata (idx integer, data blob, size integer NOT NULL DEFAULT 0, PRIMARY KEY (idx))');
  db.exec('CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer, metadata blob)');
  db.exec('CREATE TABLE trajectory_metadata_blob (id text, data blob, PRIMARY KEY (id))');
  db.prepare('INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)').run('main', Buffer.from('\x0a\x20file:///fixture/projects/har%20bor\x12\x00'));
  rows.forEach((data, idx) => db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(idx, Buffer.from(data, 'hex')));
  for (const [idx, hex] of Object.entries(steps)) db.prepare('INSERT INTO steps (idx, metadata) VALUES (?, ?)').run(Number(idx), Buffer.from(hex, 'hex'));
  db.close();
}

async function run(home, state = {}, options = {}) {
  const rows = [];
  const summary = await importAntigravity({
    home, env: {}, platform: process.platform, state, extra: [], ...options,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { summary, rows, state };
}

test('Antigravity .db conversations give one row per model call and are read once', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-antigravity-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  const app = join(home, '.gemini', 'antigravity', 'conversations', 'fixture-app.db');
  const cli = join(home, '.gemini', 'antigravity-cli', 'conversations', 'fixture-cli.db');
  makeDb(app, STANDALONE, { 1: STEP });
  // input 100, cache write 7, cache read 40, thinking 5, reply 9, a time of its own, no total, response id or model.
  const stamp = len(4, [...num(1, 1783326234), ...num(2, 724675400)]);
  const own = len(1, [...len(4, [...num(2, 100), ...num(4, 7), ...num(5, 40), ...num(9, 5), ...num(10, 9)]), ...len(9, stamp)]);
  makeDb(cli, [CLI, Buffer.from(own).toString('hex'), '0a00', 'ff']);
  fs.writeFileSync(join(home, '.gemini', 'antigravity', 'conversations', 'old.pb'), 'not read');
  const mtime = new Date('2026-01-01T00:00:00.000Z');
  fs.utimesSync(app, mtime, mtime);

  const { summary, rows, state } = await run(home);
  assert.equal(rows.length, 4);
  assert.equal(new Set(rows.map((row) => row.extId)).size, 4);
  assert.deepEqual(rows[0], {
    source: 'antigravity', extId: 'antigravity:fixture-app:fixture-response-0', at: new Date(1791307489891).toISOString(),
    provider: 'antigravity', model: 'gemini-3.1-pro-high', client: 'Antigravity', project: 'har bor', branch: null, session: 'fixture-app',
    endpoint: 'antigravity', status: 200, milliseconds: null, input: 13516, cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: 307,
    reasoning: 238, speed: null, geo: null, keyHint: null, knownCost: null, agent: null, via: 'desktop', seat: null, account: null,
  });
  // No step row for this call, so the file's last change dates it. The cache read is part of input.
  assert.deepEqual([rows[1].at, rows[1].input, rows[1].cached, rows[1].output, rows[1].reasoning], [mtime.toISOString(), 14102, 8094, 162, 107]);
  assert.deepEqual([rows[2].model, rows[2].client, rows[2].via, rows[2].input, rows[2].output, rows[2].reasoning],
    ['gemini-3.1-pro-high', 'Antigravity CLI', 'cli', 30265, 730, 659]);
  assert.deepEqual([rows[3].extId, rows[3].at, rows[3].model, rows[3].input, rows[3].cached, rows[3].cacheWrite, rows[3].output, rows[3].reasoning],
    ['antigravity:fixture-cli:1', '2026-07-06T08:23:54.724Z', null, 147, 40, 7, 14, 5]);
  assert.deepEqual([summary.id, summary.found, summary.files, summary.rows, summary.error], ['antigravity', true, 2, 4, null]);
  assert.equal(summary.keys.length, 2);

  assert.equal((await run(home, state)).rows.length, 0);

  // A quick run names the changed write-ahead log, and only that conversation is read.
  const db = new DatabaseSync(cli);
  db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(9, Buffer.from(STANDALONE[1], 'hex'));
  db.close();
  const quick = await run(home, state, { only: [`${cli}-wal`] });
  assert.deepEqual(quick.rows.map((row) => row.extId), ['antigravity:fixture-cli:fixture-response-1']);
  assert.equal(quick.summary.files, 1);

  // An added folder is read with its label, and the home it has no data in is reported as not found.
  const added = await run(join(home, 'nowhere'), {}, { extra: [{ source: 'antigravity', path: home, label: 'work' }] });
  assert.deepEqual([added.rows.length, added.rows[0].account, added.summary.found], [5, 'work', true]);
  assert.equal((await run(join(home, 'nowhere'))).summary.found, false);
});

test('Antigravity opens a conversation again only when its size, time or -wal changed', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-antigravity-'));
  let writer = null;
  // Windows refuses to delete a database that is still open, so the writer closes before the folder goes.
  t.after(() => {
    writer?.close();
    fs.rmSync(home, { force: true, recursive: true });
  });
  const file = join(home, '.gemini', 'antigravity', 'conversations', 'fixture-quiet.db');
  makeDb(file, [CLI]);
  const wal = new DatabaseSync(file);
  wal.exec('PRAGMA journal_mode = WAL');
  wal.close();
  const first = await run(home);
  assert.equal(first.rows.length, 1);

  // A file that cannot be opened shows whether the run opened it.
  fs.chmodSync(file, 0o000);
  const quiet = await run(home, first.state);
  fs.chmodSync(file, 0o644);
  assert.deepEqual([quiet.rows.length, quiet.summary.skipped], [0, 0]);

  // A live conversation writes its -wal while the .db itself stays as it was.
  const before = fs.statSync(file);
  writer = new DatabaseSync(file);
  writer.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(9, Buffer.from(STANDALONE[1], 'hex'));
  assert.deepEqual([fs.statSync(file).size, fs.statSync(file).mtimeMs], [before.size, before.mtimeMs]);
  const grown = await run(home, first.state);
  assert.deepEqual(grown.rows.map((row) => row.extId), ['antigravity:fixture-quiet:fixture-response-1']);
});
