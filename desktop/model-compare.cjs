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

async function calculateComparison(days, ledger, catalog, now, cacheComplete) {
  if (![1, 7, 30, 90].includes(days)) throw new Error("Invalid comparison range.");
  const rows = await ledger.comparisonRows(new Date(now - days * 86400000).toISOString(), new Date(now).toISOString());
  const calls = rows.filter(row => row.granularity !== "session" && Number.isFinite(row.input) && Number.isFinite(row.output) && cacheComplete(row));
  const snapshots = rows.filter(row => row.granularity === "session").length;
  return { calls: calls.length, snapshots, incomplete: rows.length - calls.length - snapshots, models: await compare(calls, catalog, ledger.prices()) };
}

const comparison = (days, ledger, catalog, now = Date.now()) => calculateComparison(days, ledger, catalog, now, () => true);
const tokenCount = value => Number.isSafeInteger(value) && value >= 0;
async function comparisonForUi(days, ledger, catalog, now = Date.now()) {
  try {
    const result = await calculateComparison(days, ledger, catalog, now, row => {
      if (!tokenCount(row.input) || !tokenCount(row.output)
          || ![row.cached, row.cacheWrite, row.cacheWrite1h].every(value => value == null || tokenCount(value))) return false;
      if (row.input === 0) return [row.cached, row.cacheWrite, row.cacheWrite1h].every(value => value == null || value === 0);
      if (!tokenCount(row.cached) || !tokenCount(row.cacheWrite) || row.cached + row.cacheWrite > row.input) return false;
      if (row.cacheWrite1h == null) return row.cacheWrite === 0;
      return row.cacheWrite1h <= row.cacheWrite;
    });
    result.models = result.models.filter(({ model, cost }) => catalog.models[model].mode !== "embedding" && cost !== 0)
      .sort((a, b) => (a.cost === null) - (b.cost === null) || (a.cost ?? 0) - (b.cost ?? 0));
    return result;
  } catch (error) {
    if (error.code === "ERR_OUT_OF_RANGE") throw new Error("A ledger value is too large to compare safely.");
    throw error;
  }
}

module.exports = { compare, comparison, comparisonForUi };
