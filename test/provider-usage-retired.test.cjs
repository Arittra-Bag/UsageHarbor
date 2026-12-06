"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { providerUsage } = require("../desktop/provider-usage.cjs");

test("provider totals retain the verified retired model price", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE calls (source TEXT, ext_id TEXT, model TEXT, input INTEGER, cached INTEGER, cache_write INTEGER,
    cache_write_1h INTEGER, output INTEGER, speed TEXT, geo TEXT, granularity TEXT, at TEXT, cost REAL)`);
  db.prepare("INSERT INTO calls VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, 90)")
    .run("claude-code", "fixture-retired", "claude-opus-4", 1000000, 0, 0, 0, 1000000, "2026-11-30T12:00:00.000Z");
  assert.deepEqual(providerUsage(db, ["2026-11-30T00:00:00.000Z", "2026-12-01T00:00:00.000Z"])["claude-code"],
    { tokens: 2000000, cost: 90, entries: 1, unpriced: 0 });
});
