"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { comparisonForUi } = require("../desktop/model-compare.cjs");

test("comparison retains paid models when this usage is free and respects tiers and overrides", async () => {
  const catalog = { models: {
    cached: { provider: "test", mode: "chat", input: 0.3, output: 2.5, cacheRead: 0 },
    tiered: { provider: "test", mode: "chat", input: 0, output: 0, tiers: [{ above: 1000000, input: 1 }] },
    overriddenPaid: { provider: "test", mode: "chat", input: 0, output: 0 },
    overriddenFree: { provider: "test", mode: "chat", input: 1, output: 1 },
    free: { provider: "test", mode: "chat", input: 0, output: 0 },
  } };
  const ledger = {
    comparisonRows: async () => [{ model: "cached", input: 1000000, output: 0, cached: 1000000, cacheWrite: 0 }],
    prices: () => [{ model: "overriddenPaid", input: 1, output: 1, cached: 0 }, { model: "overriddenFree", input: 0, output: 0 }],
  };
  const result = await comparisonForUi(7, ledger, catalog, Date.parse("2026-01-08T00:00:00Z"), ["tiered", "overriddenPaid", "overriddenFree", "free"]);
  assert.deepEqual(result.models, [{ model: "cached", cost: 0 }, { model: "tiered", cost: 0 }, { model: "overriddenPaid", cost: 0 }]);
});

test("a pinned model with a user price can be compared even when absent from the catalog", async () => {
  const catalog = { models: {} };
  const ledger = { comparisonRows: async () => [{ input: 1000000, output: 0, cached: 0, cacheWrite: 0 }],
    prices: () => [{ model: "custom-model", input: 3, output: 5 }] };
  const result = await comparisonForUi(7, ledger, catalog, Date.parse("2026-01-08T00:00:00Z"), ["custom-model"]);
  assert.deepEqual(result.models, [{ model: "custom-model", cost: 3 }]);
});
