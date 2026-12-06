"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { logAdvice } = require("../desktop/advice.cjs");

const now = Date.parse("2026-01-20T12:00:00Z");
const prices = { heavy: { input: 5, output: 20 }, light: { input: 1, output: 4 } };
const call = (fields = {}) => ({ source: "claude-code", model: "heavy", session: "synthetic-session", project: "sample",
  input: 2000, cached: 1500, output: 100, cost: 0.1, at: new Date(now).toISOString(), ...fields });

test("finds priced heavy calls with tiny output and links distinct sessions", () => {
  const findings = logAdvice([call({ output: 32 }), call({ output: 1, session: "other", cost: 0.2 }),
    call({ output: 33 }), call({ model: "light", output: 1 }), call({ output: 0 })], prices, now);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, "tiny-output");
  assert.equal(findings[0].count, 2);
  assert.ok(Math.abs(findings[0].cost - 0.3) < 1e-10);
  assert.deepEqual(findings[0].sessions.map(row => row.id), ["synthetic-session", "other"]);
});

test("reports only evidenced low cache reuse and marks missing prices", () => {
  const findings = logAdvice([call({ cached: 200, cost: null }), call({ cached: 0 }), call({ cached: 1000 }),
    call({ input: 1000, cached: 50 }), call({ cached: 1200 })], prices, now);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, "low-cache");
  assert.equal(findings[0].count, 1);
  assert.equal(findings[0].unpriced, true);
});

test("ignores session totals, missing sessions, and calls outside the range", () => {
  assert.deepEqual(logAdvice([call({ output: 1, granularity: "session" }), call({ output: 1, session: "" }),
    call({ output: 1, at: new Date(now - 15 * 86400000).toISOString() }), call({ output: 1, at: "invalid" }),
    call({ output: 1, at: new Date(now + 1).toISOString() }), call()], prices, now), []);
});

test("uses the app pricer including overrides for the expensive model threshold", () => {
  const { createPricer } = require("../desktop/pricing.cjs");
  const catalog = { models: prices };
  const pricer = createPricer({ catalog, overrides: [{ model: "light", input: 7, output: 4 }, { model: "heavy", input: 1, output: 20 }] });
  const findings = logAdvice([call({ output: 1 }), call({ model: "light", output: 1 })], prices, now, "balanced", pricer);
  assert.equal(findings[0].count, 1);
  assert.equal(findings[0].sessions[0].id, "synthetic-session");
  assert.equal(logAdvice([call({ output: 1 })], prices, now, "balanced", pricer).length, 0);
});


test("advice levels use their exact boundaries and unknown levels fall back", () => {
  const cases = [ ["fewer", 10, 16, 0.35], ["balanced", 5, 32, 0.5], ["more", 2.5, 64, 0.65] ];
  for (const [level, rate, output, ratio] of cases) {
    const models = { fixture: { input: rate, output: 1 } };
    const find = fields => logAdvice([call({ model: "fixture", input: 2000, cached: 1800, output, ...fields })], models, now, level).map(x => x.kind);
    assert.deepEqual(find({}), ["tiny-output"]);
    assert.deepEqual(find({ output: output + 1 }), []);
    assert.deepEqual(find({ output: 1000, cached: ratio * 2000 - 1 }), ["low-cache"]);
    assert.deepEqual(find({ output: 1000, cached: ratio * 2000 }), []);
    assert.deepEqual(logAdvice([call({ model: "fixture", output })], { fixture: { input: rate - 0.01 } }, now, level), []);
  }
  assert.deepEqual(logAdvice([call({ output: 1, cached: 100 })], prices, now, "off"), []);
  assert.deepEqual(logAdvice([call({ output: 32 })], prices, now, "invalid"), logAdvice([call({ output: 32 })], prices, now, "balanced"));
});

test("cache advice uses the catalog minimum and falls back to 1024", () => {
  const models = { heavy: { input: 5, minCacheTokens: 3000 } };
  assert.deepEqual(logAdvice([call({ input: 2999, cached: 100 })], models, now), []);
  assert.equal(logAdvice([call({ input: 3000, cached: 100 })], models, now)[0].kind, "low-cache");
  assert.equal(logAdvice([call({ input: 1024, cached: 100 })], prices, now)[0].kind, "low-cache");
});

test("expensive advice uses the actual call's tier and overrides", () => {
  const { createPricer } = require("../desktop/pricing.cjs");
  const models = { tiered: { input: 2, output: 10, tiers: [{ above: 1000, input: 6 }] } };
  const catalog = { models };
  const price = createPricer({ catalog });
  const rows = [call({ model: "tiered", input: 1000, cached: 900, output: 1 }),
    call({ model: "tiered", input: 1001, cached: 900, output: 1 })];
  assert.equal(logAdvice(rows, models, now, "balanced", price)[0].count, 1);
  const override = createPricer({ catalog, overrides: [{ model: "tiered", input: 1, output: 10 }] });
  assert.deepEqual(logAdvice(rows, models, now, "balanced", override), []);
});

test("finding thresholds describe the selected level and each applicable cache minimum", () => {
  const models = { high: { input: 10, minCacheTokens: 2048 }, low: { input: 10 } };
  const rows = [call({ model: "high", input: 3000, cached: 100, output: 10 }), call({ model: "low", cached: 100, output: 10 })];
  const findings = logAdvice(rows, models, now, "fewer");
  assert.deepEqual(findings.find(f => f.kind === "tiny-output").thresholds, { output: 16, inputPrice: 10 });
  assert.deepEqual(findings.find(f => f.kind === "low-cache").thresholds, { reuse: 0.35, minimums: [1024, 2048] });
});

test("zero-input calls still use price overrides", () => {
  const { createPricer } = require("../desktop/pricing.cjs");
  const catalog = { models: prices };
  const pricer = createPricer({ catalog, overrides: [{ model: "heavy", input: 1, output: 20 }, { model: "light", input: 7, output: 4 }] });
  assert.deepEqual(logAdvice([call({ input: 0, cached: 0, output: 1 })], prices, now, "balanced", pricer), []);
  assert.equal(logAdvice([call({ model: "light", input: 0, cached: 0, output: 1 })], prices, now, "balanced", pricer)[0].kind, "tiny-output");
});

test("input price thresholds include exact rates despite floating point noise", () => {
  const { createPricer } = require("../desktop/pricing.cjs");
  for (const [level, input] of [["more", 2.5], ["balanced", 5], ["fewer", 10]]) {
    const models = { fixture: { input, output: 1 } };
    const pricer = createPricer({ catalog: { models } });
    assert.equal(logAdvice([call({ model: "fixture", input: 397, cached: 0, output: 1 })], models, now, level, pricer)[0]?.kind, "tiny-output");
  }
});

test("a price below the threshold is not rounded up", () => {
  const { createPricer } = require("../desktop/pricing.cjs");
  const models = { fixture: { input: 4.999999999999, output: 1 } };
  const price = createPricer({ catalog: { models } });
  assert.deepEqual(logAdvice([call({ model: "fixture", input: 397, cached: 0, output: 1 })], models, now, "balanced", price), []);
});
