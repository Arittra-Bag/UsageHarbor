"use strict";

// What past calls would have cost with more or less of their input read from the cache, or with smaller inputs. The
// ledger's rows are never changed, only copies of them.
const { comparisonForUi, countsComplete } = require("./model-compare.cjs");
const { createPricer, lookup } = require("./pricing.cjs");

// The rows comparisonForUi counts. Any other row stays as it is, so both runs count the same calls.
const counts = row => row.granularity !== "session" && countsComplete(row);
const pause = () => new Promise(resolve => setImmediate(resolve));

// The row with its input and cached tokens set, and its cache writes scaled to part of whole.
const resize = (row, input, cached, part, whole) => ({ ...row, input, cached,
  cacheWrite: Math.floor(row.cacheWrite * part / whole), cacheWrite1h: Math.floor(row.cacheWrite1h * part / whole) });

// Copies of the rows with the change made, with what the real calls say: the share of input read from the cache and the
// model with the most calls.
async function changeAll(rows, cacheShare, maxInput) {
  const changed = [];
  const models = new Map();
  const real = { input: 0, cached: 0 };
  const capped = { input: 0, cached: 0 };
  for (let i = 0; i < rows.length; i++) {
    let row = rows[i];
    if (counts(row)) {
      if (row.model) models.set(row.model, (models.get(row.model) ?? 0) + 1);
      real.input += row.input;
      real.cached += row.cached ?? 0;
      if (maxInput !== null && row.input > maxInput) row = resize(row, maxInput, Math.floor(row.cached * maxInput / row.input), maxInput, row.input);
      capped.input += row.input;
      capped.cached += row.cached ?? 0;
    }
    changed.push(row);
    if (i % 4096 === 4095) await pause();
  }
  // The share is of all input in the range. Whole tokens, so the real share is no change at all.
  const target = cacheShare === null ? capped.cached : Math.round(cacheShare * capped.input);
  if (target !== capped.cached) {
    for (let i = 0; i < changed.length; i++) {
      const row = changed[i];
      if (row.input && counts(row)) {
        if (target < capped.cached) changed[i] = { ...row, cached: Math.round(row.cached * target / capped.cached) };
        else {
          // Every call moves the same fraction of what was not read from the cache, plain input and writes alike.
          const rest = row.input - row.cached;
          const moved = Math.round(rest * (target - capped.cached) / (capped.input - capped.cached));
          if (moved) changed[i] = resize(row, row.input, row.cached + moved, rest - moved, rest);
        }
      }
      if (i % 4096 === 4095) await pause();
    }
  }
  return { changed, cacheLowered: target < capped.cached, share: real.input ? real.cached / real.input : null,
    most: [...models].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null };
}

// With no model given, the one with the most calls in the range is used.
async function whatIfOnce(days, ledger, catalog, { model = null, cacheShare = null, maxInput = null } = {}, now = Date.now()) {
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
  const { changed, cacheLowered, share, most } = await changeAll(rows, cacheShare, maxInput);
  model ??= most;
  const result = { days, model, calls: before.calls, snapshots: before.snapshots, incomplete: before.incomplete, cacheShareNow: share,
    baseline: null, changed: null, difference: null, percent: null, fetchedAt: catalog.fetchedAt ?? null,
    listed: Boolean(lookup(catalog.models, model, {})), custom: false, noCachePrice: false, cacheLowered, reason: null };
  if (!before.calls) return { ...result, reason: "No calls with full token counts in this range." };
  const baseline = costIn(before);
  if (baseline === null) {
    if (!model) return { ...result, reason: "These calls do not name a model. Choose one." };
    // comparisonForUi leaves out free models and models that write no answers, so the pricer says which of the three this is.
    const price = createPricer({ catalog, overrides });
    const { cost } = price({ model, input: 1, output: 1 });
    if (cost === null) return { ...result, reason: `There is no known price for ${model}. You can add one in Sources and settings.` };
    if (cost > 0) return { ...result, reason: `${model} does not write answers, so its price cannot be compared.` };
    return { ...result, baseline: 0, changed: 0, difference: 0, custom: price.custom(model), reason: `${model} is free, so these calls would cost nothing with or without a change.` };
  }
  const after = costIn(await run(() => changed));
  const difference = after - baseline;
  // A price the owner typed replaces the listed cache read price, even when its cache price was left empty.
  const typed = lookup(Object.fromEntries(overrides.map(price => [price.model, price])), model, {});
  const cacheRead = typed ? typed.cached : lookup(catalog.models, model)?.cacheRead;
  return { ...result, baseline, changed: after, difference, percent: baseline ? difference / baseline * 100 : null,
    custom: Boolean(typed), noCachePrice: !Number.isFinite(cacheRead) };
}

// The ledger refuses a read that new usage changed part way. While logs grow that is common, so everything is read once more
// before the person is told.
const whatIf = (...args) => whatIfOnce(...args).catch(error => {
  if (!error.message.startsWith("The ledger changed")) throw error;
  return whatIfOnce(...args);
});

module.exports = { whatIf };
