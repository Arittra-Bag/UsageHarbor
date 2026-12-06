"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { comparisonForUi } = require("../desktop/model-compare.cjs");

test("comparison list hides embeddings and zero costs, sorts prices, and keeps missing prices", async () => {
  const catalog = { models: {
    expensive: { mode: "chat", input: 5, output: 5 },
    embedding: { mode: "embedding", input: 1, output: 1 },
    missing: { mode: "chat", input: 2 },
    free: { mode: "chat", input: 0, output: 0 },
    cheap: { mode: "chat", input: 1, output: 1 },
  } };
  const ledger = { comparisonRows: async () => [{ input: 1000000, output: 0, cached: 0, cacheWrite: 0 }], prices: () => [] };
  const result = await comparisonForUi(7, ledger, catalog, Date.parse("2026-01-08T00:00:00Z"));
  assert.deepEqual(result.models, [{ model: "cheap", cost: 1 }, { model: "expensive", cost: 5 }, { model: "missing", cost: null }]);
  assert.equal(result.calls, 1);
});
