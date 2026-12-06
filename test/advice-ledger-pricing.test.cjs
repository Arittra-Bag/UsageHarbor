"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { openLedger } = require("../desktop/ledger.cjs");
const { createPricer } = require("../desktop/pricing.cjs");
const { logAdvice } = require("../desktop/advice.cjs");

test("persisted call multipliers and overrides reach advice through planner rows", t => {
  const home = mkdtempSync(join(tmpdir(), "advice-ledger-"));
  const ledger = openLedger(join(home, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(home, { recursive: true, force: true }); });
  const now = Date.parse("2026-01-20T12:00:00Z");
  const models = { fixture: { input: 2, output: 1, fast: 3, us: 3 } };
  const catalog = { models };
  const row = { source: "claude-code", model: "fixture", at: new Date(now).toISOString(), input: 2000, cached: 1500, output: 1 };
  ledger.insert([{ ...row, extId: "fast", session: "fast", speed: "fast" }, { ...row, extId: "region", session: "region", geo: "us" },
    { ...row, extId: "plain", session: "plain" }]);
  const calls = ledger.plannerRows(new Date(now - 1000).toISOString(), true).calls;
  assert.deepEqual(calls.map(r => [r.speed, r.geo]), [["fast", null], [null, "us"], [null, null]]);
  assert.equal(logAdvice(calls, models, now, "balanced", createPricer({ catalog }))[0].count, 2);
  ledger.savePrice("fixture", 1, null, 1);
  assert.deepEqual(logAdvice(calls, models, now, "balanced", createPricer({ catalog, overrides: ledger.prices() })), []);
});
