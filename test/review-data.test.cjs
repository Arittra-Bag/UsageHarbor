"use strict";

// Cases from the final 2.0 review: data correctness and privacy. Every fixture is synthetic.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createHash } = require("node:crypto");
const { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { tmpdir } = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { openLedger } = require("../desktop/ledger.cjs");
const { createPricer } = require("../desktop/pricing.cjs");

const HOUR = 3600000;
const iso = ms => new Date(ms).toISOString();
const hash = id => createHash("sha256").update(id).digest("hex").slice(0, 16);

// Windows cannot delete an open database, so the ledger closes before its folder goes.
function open(t) {
  const folder = mkdtempSync(join(tmpdir(), "harbor-review-"));
  const file = join(folder, "ledger.sqlite");
  const ledger = openLedger(file);
  const db = new DatabaseSync(file);
  t.after(() => { db.close(); ledger.close(); rmSync(folder, { recursive: true, force: true }); });
  return { ledger, db, folder };
}

test("a session total row is priced at the base rate on insert and after a reprice", t => {
  const { ledger, db } = open(t);
  const catalog = { models: { "fixture-tiered": { input: 1, output: 10, tiers: [{ above: 200000, input: 2, output: 15 }] } } };
  ledger.setPricer(createPricer({ catalog }));
  // 40 calls of 75,000 prompt tokens each: no call is near the tier line, but their sum is far above it.
  const row = { source: "droid", at: "2026-11-30T12:00:00.000Z", provider: "fixture", model: "fixture-tiered", input: 3_000_000, cached: 0, output: 100_000 };
  ledger.insert([{ ...row, extId: "session", granularity: "session" }, { ...row, extId: "call" }]);
  const costs = () => db.prepare("SELECT cost FROM calls ORDER BY ext_id DESC").all().map(found => found.cost);
  // One real call that long does pay the long prompt price.
  assert.deepEqual(costs(), [4, 7.5]);
  db.exec("UPDATE calls SET cost = NULL");
  ledger.reprice();
  assert.deepEqual(costs(), [4, 7.5]);
});
