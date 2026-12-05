"use strict";

const { createPricer } = require("./pricing.cjs");

function compare(rows, catalog, overrides = []) {
  const price = createPricer({ catalog, overrides });
  return Object.keys(catalog.models).map(model => {
    let cost = 0;
    for (const row of rows) {
      const result = price({ ...row, model, knownCost: null });
      if (result.cost == null || !Number.isFinite(result.cost)) return { model, cost: null };
      cost += result.cost;
    }
    return { model, cost: price({ model, input: 0, output: 0 }).cost == null ? null : cost };
  });
}

module.exports = { compare };
