"use strict";

// What past calls would have cost with more or less of their input read from the cache, or with smaller inputs. The
// ledger's rows are never changed, only copies of them.
const { comparisonForUi, countsComplete } = require("./model-compare.cjs");
const { lookup } = require("./pricing.cjs");

function change(row, cacheShare, maxInput) {
  // A row comparisonForUi leaves out stays as it is, so both runs count the same calls.
  if (!row.input || !countsComplete(row)) return row;
  const input = Math.min(row.input, maxInput ?? row.input);
  if (cacheShare === null && input === row.input) return row;
  const cached = Math.floor(cacheShare === null ? row.cached * input / row.input : input * cacheShare);
  const cacheWrite = Math.min(Math.floor(row.cacheWrite * input / row.input), input - cached);
  // A smaller cache write keeps its split between 5 minute and 1 hour writes.
  const cacheWrite1h = row.cacheWrite ? Math.floor(row.cacheWrite1h * cacheWrite / row.cacheWrite) : row.cacheWrite1h;
  return { ...row, input, cached, cacheWrite, cacheWrite1h };
}

// Copies of the rows with the change made, the share of input the real calls read from the cache, and the model with the most calls.
async function readAll(rows, cacheShare, maxInput) {
  const changed = [];
  const models = new Map();
  let input = 0;
  let cached = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    changed.push(change(row, cacheShare, maxInput));
    if (row.granularity !== "session" && countsComplete(row)) {
      input += row.input;
      cached += row.cached ?? 0;
      if (row.model) models.set(row.model, (models.get(row.model) ?? 0) + 1);
    }
    if (i % 4096 === 4095) await new Promise(resolve => setImmediate(resolve));
  }
  return { changed, share: input ? cached / input : null, most: [...models].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null };
}

// With no model given, the one with the most calls in the range is used.
async function whatIf(days, ledger, catalog, { model = null, cacheShare = null, maxInput = null } = {}, now = Date.now()) {
  if (model !== null && (typeof model !== "string" || !model)) throw new Error("Choose a model.");
  if (cacheShare !== null && !(Number.isFinite(cacheShare) && cacheShare >= 0 && cacheShare <= 1)) {
    throw new Error("The share read from the cache must be from 0% to 100%.");
  }
  if (maxInput !== null && !(Number.isSafeInteger(maxInput) && maxInput >= 1)) {
    throw new Error("The most input per call must be a whole number, 1 or more.");
  }
  const overrides = ledger.prices();
  let rows;
  const run = read => comparisonForUi(days, { comparisonRows: read, prices: () => overrides }, catalog, now, model === null ? [] : [model]);
  const costIn = ({ models }) => models.find(item => item.model === model)?.cost ?? null;
  const before = await run(async (since, until) => (rows = await ledger.comparisonRows(since, until)));
  const { changed, share, most } = await readAll(rows, cacheShare, maxInput);
  model ??= most;
  const result = { days, model, calls: before.calls, snapshots: before.snapshots, incomplete: before.incomplete, cacheShareNow: share,
    baseline: null, changed: null, difference: null, percent: null, fetchedAt: catalog.fetchedAt ?? null, custom: false, noCachePrice: false, reason: null };
  if (!before.calls) return { ...result, reason: "No calls with full token counts in this range." };
  const baseline = costIn(before);
  if (baseline === null) return { ...result, reason: model ? `There is no known price for ${model}.` : "These calls do not name a model. Choose one." };
  const after = costIn(await run(() => changed));
  const difference = after - baseline;
  // A price the owner typed replaces the listed cache read price, even when its cache price was left empty.
  const typed = lookup(Object.fromEntries(overrides.map(price => [price.model, price])), model, {});
  const cacheRead = typed ? typed.cached : lookup(catalog.models, model)?.cacheRead;
  return { ...result, baseline, changed: after, difference, percent: baseline ? difference / baseline * 100 : null,
    custom: Boolean(typed), noCachePrice: !Number.isFinite(cacheRead) };
}

module.exports = { whatIf };
