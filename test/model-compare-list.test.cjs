"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { comparisonForUi } = require("../desktop/model-compare.cjs");

test("comparison lists used and pinned models in cost order, an unpriced used model last, not the rest of their provider", async () => {
  const catalog = { models: {
    expensive: { provider: "first", mode: "chat", input: 5, output: 5 },
    embedding: { provider: "first", mode: "embedding", input: 1, output: 1 },
    missing: { provider: "first", mode: "chat", input: 2 },
    free: { provider: "first", mode: "chat", input: 0, output: 0 },
    other: { provider: "second", mode: "chat", input: 3, output: 3 },
    pinned: { provider: "third", mode: "chat", input: 4, output: 4 },
    image: { provider: "first", mode: "image", input: 1, output: 1 },
    cheap: { provider: "first", mode: "chat", input: 1, output: 1 },
  } };
  const ledger = { comparisonRows: async () => ["cheap", "mystery"].map(model => ({ model, input: 1000000, output: 0, cached: 0, cacheWrite: 0 })), prices: () => [] };
  const result = await comparisonForUi(7, ledger, catalog, Date.parse("2026-01-08T00:00:00Z"), ["pinned"]);
  assert.deepEqual(result.models, [{ model: "cheap", cost: 2 }, { model: "pinned", cost: 8 }, { model: "mystery", cost: null }]);
  for (const model of ["expensive", "free", "other", "missing"]) assert.ok(!result.models.some(item => item.model === model), `${model} was neither used nor added`);
  assert.equal(result.calls, 2);
});

test("used aliases keep their own name and excluded rows still count as used, without losing tier pricing", async () => {
  const catalog = { models: {
    used: { provider: "first", mode: "chat", input: 1, output: 1 },
    tiered: { provider: "second", mode: "responses", input: 1, output: 1, tiers: [{ above: 100, input: 4 }] },
    third: { provider: "third", mode: "chat", input: 1, output: 1 },
  } };
  const ledger = { comparisonRows: async () => [
    { model: "used-high", input: 101, output: 0, cached: 0, cacheWrite: 0 },
    { model: "tiered", granularity: "session" },
  ], prices: () => [] };
  const result = await comparisonForUi(7, ledger, catalog);
  assert.equal(result.calls, 1);
  assert.equal(result.snapshots, 1);
  assert.deepEqual(result.models.map(item => item.model), ["used-high", "tiered"]);
  assert.ok(Math.abs(result.models[1].cost - 404 / 1e6) < 1e-12);
});

test("pinned alias keeps its inherited cache prices with an override and pulls in no other model", async () => {
  const catalog = { models: {
    alpha: { provider: "first", mode: "chat", input: 1, output: 1, cacheWrite: 3, tiers: [{ above: 100, input: 2 }] },
    mini: { provider: "first", mode: "responses", input: 0.5, output: 0.5 },
    other: { provider: "second", mode: "chat", input: 1, output: 1 },
  } };
  const ledger = {
    comparisonRows: async () => [100, 101].map(input => ({ model: "alpha-high", input, output: 0, cached: 0, cacheWrite: 10, cacheWrite1h: 0 })),
    prices: () => [{ model: "alpha-high", input: 3, output: 3 }],
  };
  const result = await comparisonForUi(7, ledger, catalog, Date.now(), ["alpha-high"]);
  assert.deepEqual(result.models.map(item => item.model), ["alpha-high"]);
  assert.ok(Math.abs(result.models[0].cost - 603 / 1e6) < 1e-12);
});
