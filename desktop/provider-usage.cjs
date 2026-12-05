"use strict";

// Counts each stored call once and keeps missing tokens or prices from looking like zero.
function providerUsage(db, range, price) {
  const result = {};
  const rows = db.prepare(`SELECT source, count(*) AS entries, sum(input) AS input, sum(output) AS output,
    sum(input IS NULL OR output IS NULL OR ext_id IS NULL) AS incomplete,
    sum(CASE WHEN known_cost IS NULL THEN cost ELSE 0 END) AS cost,
    sum((known_cost IS NULL AND cost IS NULL) OR (source = 'copilot' AND granularity = 'session')) AS unpriced
    FROM calls WHERE source IN ('claude-code', 'codex', 'copilot') AND at >= ? AND at <= ?
    GROUP BY source`).all(...range);
  for (const row of rows) result[row.source] = { tokens: row.incomplete ? null : row.input + row.output,
    cost: row.incomplete || row.unpriced ? null : row.cost, entries: row.entries };
  for (const row of db.prepare(`SELECT source, model, input, cached, cache_write AS cacheWrite, cache_write_1h AS cacheWrite1h,
    output, speed, geo, granularity FROM calls WHERE source IN ('claude-code', 'codex', 'copilot')
    AND at >= ? AND at <= ? AND known_cost IS NOT NULL`).iterate(...range)) {
    const item = result[row.source];
    if (!item || item.cost === null) continue;
    const cost = price({ ...row, knownCost: null }).cost;
    if (cost == null) item.cost = null;
    else item.cost += cost;
  }
  // A relay row may have replaced any imported row, and the ledger no longer records its original source.
  if (db.prepare("SELECT 1 FROM calls WHERE source = 'relay' AND at >= ? AND at <= ? LIMIT 1").get(...range)) {
    for (const item of Object.values(result)) { item.tokens = null; item.cost = null; }
  }
  return result;
}
module.exports = { providerUsage };
