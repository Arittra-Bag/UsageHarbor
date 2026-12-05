"use strict";

const { loadCatalog, lookup, createPricer } = require("./pricing.cjs");
const catalog = loadCatalog();
const price = createPricer({ catalog });
const integer = value => Number.isSafeInteger(value) && value >= 0;
const cache = new WeakMap();
const copy = value => Object.fromEntries(Object.entries(value).map(([source, item]) => [source, { ...item }]));

function componentCounts(row) {
  const cached = row.cached ?? (row.input === 0 ? 0 : null);
  const write = row.cacheWrite ?? (row.input === 0 ? 0 : null);
  const write1h = row.cacheWrite1h ?? (write === 0 ? 0 : null);
  if (!integer(cached) || !integer(write) || !integer(write1h) || !Number.isSafeInteger(cached + write)
    || cached + write > row.input || write1h > write) return null;
  return { cached, write, write1h };
}

function supportedPrice(row, entry) {
  const components = componentCounts(row);
  if (!components) return false;
  const tier = row.granularity === "session" ? null : (entry.tiers ?? []).findLast(value => value.above < row.input);
  const rates = tier ? { ...entry, ...tier } : entry;
  const { cached, write, write1h } = components;
  if (cached > 0 && !Number.isFinite(rates.cacheRead)) return false;
  if (write > write1h && !Number.isFinite(rates.cacheWrite)) return false;
  if (write1h > 0 && !Number.isFinite(rates.cacheWrite1h)) return false;
  if (row.speed === "fast" && !(entry.fast > 0)) return false;
  if (row.geo === "us" && !(entry.us > 0)) return false;
  return true;
}

function addRow(result, row) {
  const item = result[row.source] ??= { tokens: 0, cost: 0, entries: 0 };
  item.entries++;
  if (!row.extId || !integer(row.input) || !integer(row.output)
    || !Number.isSafeInteger(row.input + row.output) || (item.tokens !== null && !Number.isSafeInteger(item.tokens + row.input + row.output))) {
    item.tokens = null;
    item.cost = null;
    return;
  }
  if (item.tokens !== null) item.tokens += row.input + row.output;
  if (item.cost === null) return;
  const entry = lookup(catalog.models, row.model, {});
  if ((row.source === "copilot" && row.granularity === "session") || !entry || !supportedPrice(row, entry)) {
    item.cost = null;
    return;
  }
  const cost = price({ ...row, knownCost: null }).cost;
  if (!Number.isFinite(cost) || !Number.isFinite(item.cost + cost)) item.cost = null;
  else item.cost += cost;
}

// Counts each stored call once and prices it only from the bundled catalog.
function providerUsage(db, range) {
  const changes = db.prepare("SELECT total_changes() AS n").get().n;
  const version = db.prepare("PRAGMA data_version").get().data_version;
  let saved = cache.get(db);
  if (!saved) { saved = new Map(); cache.set(db, saved); }
  const previous = saved.get(range[0]);
  if (previous && previous.changes === changes && previous.version === version && range[1] >= previous.end
    && (!previous.next || range[1] < previous.next)) return copy(previous.value);
  const result = {};
  const rows = db.prepare(`SELECT source, ext_id AS extId, model, input, cached, cache_write AS cacheWrite,
    cache_write_1h AS cacheWrite1h, output, speed, geo, granularity FROM calls
    WHERE source IN ('claude-code', 'codex', 'copilot') AND at >= ? AND at <= ?`);
  for (const row of rows.iterate(...range)) addRow(result, row);
  // A relay row may have replaced any imported row, and the ledger no longer records its original source.
  if (db.prepare("SELECT 1 FROM calls WHERE source = 'relay' AND at >= ? AND at <= ? LIMIT 1").get(...range)) {
    for (const item of Object.values(result)) { item.tokens = null; item.cost = null; }
  }
  const next = db.prepare("SELECT at FROM calls WHERE at > ? ORDER BY at LIMIT 1").get(range[1])?.at ?? null;
  if (db.prepare("SELECT total_changes() AS n").get().n === changes && db.prepare("PRAGMA data_version").get().data_version === version) {
    saved.set(range[0], { changes, version, end: range[1], next, value: result });
    if (saved.size > 4) saved.delete(saved.keys().next().value);
  }
  return copy(result);
}
module.exports = { providerUsage };
