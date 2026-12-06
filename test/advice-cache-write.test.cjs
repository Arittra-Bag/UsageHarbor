"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { logAdvice } = require("../desktop/advice.cjs");

const now = Date.parse("2026-01-20T12:00:00Z");
const row = { source: "claude-code", session: "fixture", model: "fixture", at: new Date(now).toISOString(), output: 100, cost: 1 };
const findings = fields => logAdvice([{ ...row, ...fields }], {}, now);

test("cache writes do not count against measured reuse", () => {
  assert.deepEqual(findings({ input: 10000, cacheWrite: 8000, cached: 1200 }), []);
});

test("cache writes do not count toward the minimum input", () => {
  assert.deepEqual(findings({ input: 2000, cacheWrite: 1500, cached: 100 }), []);
});

test("low reuse without cache writes remains a finding", () => {
  assert.equal(findings({ input: 2000, cacheWrite: 0, cached: 200 })[0].kind, "low-cache");
  assert.equal(findings({ input: 2000, cached: 200 })[0].kind, "low-cache");
});
