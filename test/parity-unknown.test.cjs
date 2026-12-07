'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { harborDaily } = require('../scripts/parity-ccusage.cjs');

test('synthetic parity rejects incomplete or inconsistent counts and accepts zeros', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE calls (at TEXT, source TEXT, model TEXT, project TEXT, session TEXT, input INTEGER, cached INTEGER, cache_write INTEGER, cache_write_1h INTEGER, output INTEGER, reasoning INTEGER, cost REAL)');
  const insert = db.prepare("INSERT INTO calls VALUES ('2026-12-01T12:00:00.000Z', 'claude-code', 'fixture-model', NULL, NULL, ?, ?, ?, 0, ?, 0, 1)");
  const replace = rows => { db.exec('DELETE FROM calls'); for (const row of rows) insert.run(...row); };
  const known = [10, 2, 3, 4];
  for (const missing of [[null, 2, 3, 4], [10, null, 3, 4], [10, 2, 3, null], [10, 2, null, 4]]) {
    replace([known, missing]);
    assert.throws(() => harborDaily(db), /Incomplete token counts/);
  }
  replace([[4, 2, 3, 0], [100, 0, 0, 0]]);
  assert.throws(() => harborDaily(db), /Inconsistent token counts/);
  replace([[0, 0, 0, 0]]);
  assert.deepEqual(harborDaily(db), [{ day: '2026-12-01', inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalCost: 1 }]);
});
