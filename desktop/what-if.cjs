"use strict";

const { comparisonForUi } = require("./model-compare.cjs");
const { lookup } = require("./pricing.cjs");

const tokenCount = value => Number.isSafeInteger(value) && value >= 0;

// The same calls comparisonForUi counts. Any other row must stay as it is, or a change could make it count.
const complete = row => row.input > 0 && [row.input, row.output, row.cached, row.cacheWrite].every(tokenCount)
  && row.cached + row.cacheWrite <= row.input
  && (row.cacheWrite1h == null ? row.cacheWrite === 0 : tokenCount(row.cacheWrite1h) && row.cacheWrite1h <= row.cacheWrite);

function change(row, cacheShare, maxInput) {
  if (!complete(row)) return row;
  const input = Math.min(row.input, maxInput ?? row.input);
  if (cacheShare === null && input === row.input) return row;
  const cached = Math.floor(cacheShare === null ? row.cached * input / row.input : input * cacheShare);
  const cacheWrite = Math.min(Math.floor(row.cacheWrite * input / row.input), input - cached);
  // A smaller cache write keeps its split between 5 minute and 1 hour writes.
  const cacheWrite1h = row.cacheWrite ? Math.floor(row.cacheWrite1h * cacheWrite / row.cacheWrite) : row.cacheWrite1h;
  return { ...row, input, cached, cacheWrite, cacheWrite1h };
}

async function changeAll(rows, cacheShare, maxInput) {
  const changed = [];
  for (let i = 0; i < rows.length; i++) {
    changed.push(change(rows[i], cacheShare, maxInput));
    if (i % 4096 === 4095) await new Promise(resolve => setImmediate(resolve));
  }
  return changed;
}

async function whatIf(days, ledger, catalog, { model, cacheShare = null, maxInput = null } = {}, now = Date.now()) {
  if (typeof model !== "string" || !model) throw new Error("Choose a model.");
  if (cacheShare !== null && !(Number.isFinite(cacheShare) && cacheShare >= 0 && cacheShare <= 1)) {
    throw new Error("The cache share must be from 0% to 100%.");
  }
  if (maxInput !== null && !(Number.isSafeInteger(maxInput) && maxInput >= 1)) {
    throw new Error("The largest input must be a whole number of 1 or more.");
  }
  const overrides = ledger.prices();
  let rows;
  const run = async read => {
    const result = await comparisonForUi(days, { comparisonRows: read, prices: () => overrides }, catalog, now, [model]);
    return { calls: result.calls, cost: result.models.find(item => item.model === model)?.cost ?? null };
  };
  const before = await run(async (since, until) => (rows = await ledger.comparisonRows(since, until)));
  const result = { model, calls: before.calls, baseline: null, changed: null, difference: null, percent: null,
    fetchedAt: catalog.fetchedAt ?? null, noCachePrice: false, reason: null };
  if (!before.calls) return { ...result, reason: "No calls with full token counts in this range." };
  if (before.cost === null) return { ...result, reason: `There is no known price for ${model}.` };
  const after = await run(() => changeAll(rows, cacheShare, maxInput));
  const difference = after.cost - before.cost;
  // A price the owner typed replaces the listed cache read price, even when its cache price was left empty.
  const custom = lookup(Object.fromEntries(overrides.map(price => [price.model, price])), model, {});
  const cacheRead = custom ? custom.cached : lookup(catalog.models, model)?.cacheRead;
  return { ...result, baseline: before.cost, changed: after.cost, difference,
    percent: before.cost ? difference / before.cost * 100 : null, noCachePrice: !Number.isFinite(cacheRead) };
}

module.exports = { whatIf };
