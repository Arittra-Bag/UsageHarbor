'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { harborDaily, validateFixture } = require('../scripts/parity-ccusage.cjs');

test('per-row one-hour cache writes cannot exceed total writes', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE calls (at TEXT, source TEXT, model TEXT, project TEXT, session TEXT, input INTEGER, cached INTEGER, cache_write INTEGER, cache_write_1h INTEGER, output INTEGER, reasoning INTEGER, cost REAL)');
  db.exec("INSERT INTO calls VALUES ('2026-12-01T12:00:00.000Z', 'claude-code', 'fixture-model', NULL, NULL, 10, 0, 3, 4, 0, 0, 1), ('2026-12-01T12:00:00.000Z', 'claude-code', 'fixture-model', NULL, NULL, 100, 0, 50, 0, 0, 0, 1)");
  assert.throws(() => harborDaily(db), /Inconsistent token counts/);
});

test('synthetic source requires explicit counts but accepts zero', () => {
  const usage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const line = { message: { usage } };
  assert.doesNotThrow(() => validateFixture([line]));
  for (const field of Object.keys(usage)) {
    const incomplete = { ...usage };
    delete incomplete[field];
    assert.throws(() => validateFixture([{ message: { usage: incomplete } }]), /Incomplete synthetic usage/);
    assert.throws(() => validateFixture([{ message: { usage: { ...usage, [field]: null } } }]), /Incomplete synthetic usage/);
  }
});
