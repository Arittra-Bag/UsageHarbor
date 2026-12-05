"use strict";

const { createPricer } = require("./pricing.cjs");

async function compare(rows, catalog, overrides = []) {
  const price = createPricer({ catalog, overrides });
  const models = [];
  let work = 0;
  for (const model of Object.keys(catalog.models)) {
    let cost = 0;
    for (const row of rows) {
      const result = price({ ...row, model, knownCost: null });
      if (result.cost == null || !Number.isFinite(result.cost)) { cost = null; break; }
      cost += result.cost;
      if (++work % 4096 === 0) await new Promise(resolve => setImmediate(resolve));
    }
    models.push({ model, cost: price({ model, input: 0, output: 0 }).cost == null ? null : cost });
  }
  return models;
}

async function comparison(days, ledger, catalog, now = Date.now()) {
  if (![1, 7, 30, 90].includes(days)) throw new Error("Invalid comparison range.");
  const rows = await ledger.comparisonRows(new Date(now - days * 86400000).toISOString(), new Date(now).toISOString());
  const calls = rows.filter(row => row.granularity !== "session" && Number.isFinite(row.input) && Number.isFinite(row.output));
  const snapshots = rows.filter(row => row.granularity === "session").length;
  return { calls: calls.length, snapshots, incomplete: rows.length - calls.length - snapshots, models: await compare(calls, catalog, ledger.prices()) };
}

module.exports = { compare, comparison };
