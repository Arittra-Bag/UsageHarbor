"use strict";

const { createPricer, lookup } = require("./pricing.cjs");
const { RANGES } = require("./ledger.cjs");

async function compare(rows, catalog, overrides = [], candidates = Object.keys(catalog.models)) {
  const price = createPricer({ catalog, overrides });
  const boundaries = [...new Set(Object.values(catalog.models).flatMap(entry => (entry.tiers ?? []).map(tier => tier.above)))].sort((a, b) => a - b);
  const groups = new Map();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const tier = boundaries.findIndex(boundary => row.input <= boundary);
    const key = `${tier}:${row.input === 0}:${row.speed === "fast"}:${row.geo === "us"}:${row.granularity === "session"}`;
    let group = groups.get(key);
    if (!group) groups.set(key, group = { input: row.input, speed: row.speed, geo: row.geo, granularity: row.granularity, uncached: 0, cached: 0, write: 0, write1h: 0, output: 0 });
    const cached = Number.isFinite(row.cached) && row.cached > 0 ? row.cached : 0;
    const write = Number.isFinite(row.cacheWrite) && row.cacheWrite > 0 ? row.cacheWrite : 0;
    const write1h = Math.min(Number.isFinite(row.cacheWrite1h) && row.cacheWrite1h > 0 ? row.cacheWrite1h : 0, write);
    group.uncached += Math.max(0, row.input - cached - write);
    group.cached += cached;
    group.write += write - write1h;
    group.write1h += write1h;
    group.output += Number.isFinite(row.output) && row.output > 0 ? row.output : 0;
    if (i % 4096 === 4095) await new Promise(resolve => setImmediate(resolve));
  }
  const models = [];
  for (const model of candidates) {
    let cost = 0;
    for (const group of groups.values()) {
      const input = Math.max(1, group.input);
      const base = { model, input: group.input, output: 0, speed: group.speed, geo: group.geo, granularity: group.granularity };
      const plain = price(base).cost;
      if (plain == null || !Number.isFinite(plain)) { cost = null; break; }
      const read = price({ ...base, cached: input }).cost;
      const write = price({ ...base, cacheWrite: input }).cost;
      const write1h = price({ ...base, cacheWrite: input, cacheWrite1h: input }).cost;
      const output = price({ ...base, output: input }).cost - plain;
      cost += (group.uncached * plain + group.cached * read + group.write * write + group.write1h * write1h + group.output * output) / input;
    }
    models.push({ model, cost: price({ model, input: 0, output: 0 }).cost == null ? null : cost });
  }
  return models;
}

async function calculateComparison(days, ledger, catalog, now, cacheComplete, overrides, candidates) {
  if (!RANGES.includes(days)) throw new Error("Invalid comparison range.");
  const rows = await ledger.comparisonRows(new Date(now - days * 86400000).toISOString(), new Date(now).toISOString());
  const calls = rows.filter(row => row.granularity !== "session" && Number.isFinite(row.input) && Number.isFinite(row.output) && cacheComplete(row));
  const snapshots = rows.filter(row => row.granularity === "session").length;
  return { calls: calls.length, snapshots, incomplete: rows.length - calls.length - snapshots, models: await compare(calls, catalog, overrides ?? ledger.prices(), candidates?.(rows)) };
}

const comparison = (days, ledger, catalog, now = Date.now()) => calculateComparison(days, ledger, catalog, now, () => true);
const tokenCount = value => Number.isSafeInteger(value) && value >= 0;
// Whether a call has every token count its price needs.
function countsComplete(row) {
  if (!tokenCount(row.input) || !tokenCount(row.output)
      || ![row.cached, row.cacheWrite, row.cacheWrite1h].every(value => value == null || tokenCount(value))) return false;
  if (row.input === 0) return [row.cached, row.cacheWrite, row.cacheWrite1h].every(value => value == null || value === 0);
  if (!tokenCount(row.cached) || !tokenCount(row.cacheWrite) || row.cached + row.cacheWrite > row.input) return false;
  if (row.cacheWrite1h == null) return row.cacheWrite === 0;
  return row.cacheWrite1h <= row.cacheWrite;
}
async function comparisonForUi(days, ledger, catalog, now = Date.now(), pinned = []) {
  try {
    const overrides = ledger.prices();
    let used = new Set();
    catalog = { ...catalog, models: { ...catalog.models } };
    const result = await calculateComparison(days, ledger, catalog, now, countsComplete, overrides, rows => {
      // Only the models in this range plus the added ones. Each joins this copy of the list under its own name, so an alias keeps its base price.
      used = new Set(rows.map(row => row.model));
      const names = [...new Set([...rows.map(row => row.model).filter(model => typeof model === "string" && model), ...pinned])];
      for (const model of names) catalog.models[model] ??= lookup(catalog.models, model) ?? { mode: "chat" };
      return names.filter(model => ["chat", "responses"].includes(catalog.models[model].mode));
    });
    const custom = Object.fromEntries(overrides.filter(o => o && typeof o.model === "string" && Number.isFinite(o.input) && Number.isFinite(o.output)).map(o => [o.model, o]));
    const fields = ["input", "output", "cacheRead", "cacheWrite", "cacheWrite1h"];
    result.models = result.models.filter(({ model, cost }) => {
      const entry = catalog.models[model];
      // A model you used stays without a price, sorted last, so the card still lists every one of yours.
      if (cost === null) return used.has(model);
      const override = lookup(custom, model, {});
      const rates = override ? [{ ...entry, input: override.input, output: override.output, cacheRead: override.cached }] : [entry, ...(entry.tiers ?? [])];
      return rates.some(rate => fields.some(field => rate[field] > 0));
    })
      .sort((a, b) => (a.cost === null) - (b.cost === null) || (a.cost ?? 0) - (b.cost ?? 0));
    return result;
  } catch (error) {
    if (error.code === "ERR_OUT_OF_RANGE") throw new Error("A ledger value is too large to compare safely.");
    throw error;
  }
}

module.exports = { compare, comparison, comparisonForUi, countsComplete };
