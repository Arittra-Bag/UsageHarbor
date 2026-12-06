"use strict";

const { LIMIT_SOURCES } = require("./sources.cjs");
const cache = new WeakMap();
const copy = value => Object.fromEntries(Object.entries(value).map(([source, item]) => [source, { ...item }]));

function providerUsage(db, range) {
  const changes = db.prepare("SELECT total_changes() AS n").get().n;
  const version = db.prepare("PRAGMA data_version").get().data_version;
  let saved = cache.get(db);
  if (!saved) { saved = new Map(); cache.set(db, saved); }
  const previous = saved.get(range[0]);
  if (previous && previous.changes === changes && previous.version === version && range[1] >= previous.end
    && (!previous.next || range[1] < previous.next)) return copy(previous.value);
  const result = {};
  const sources = [...Object.values(LIMIT_SOURCES), "relay"];
  const rows = db.prepare(`SELECT source, count(*) AS entries,
    sum(CAST(input AS REAL) + output) AS tokens,
    sum(CASE WHEN source = ? AND granularity = 'session' THEN NULL ELSE cost END) AS cost,
    count(CASE WHEN source = ? AND granularity = 'session' THEN NULL ELSE cost END) AS priced,
    sum(CASE WHEN ext_id IS NULL OR ext_id = '' OR input IS NULL OR output IS NULL OR input < 0 OR output < 0
      OR input > 9007199254740991 OR output > 9007199254740991
      OR input != CAST(input AS INTEGER) OR output != CAST(output AS INTEGER) THEN 1 ELSE 0 END) AS invalid
    FROM calls WHERE source IN (${sources.map(() => "?").join(", ")}) AND at >= ? AND at <= ? GROUP BY source`).all(LIMIT_SOURCES.copilot, LIMIT_SOURCES.copilot, ...sources, ...range);
  const relay = rows.some(row => row.source === "relay");
  for (const row of rows) {
    if (row.source === "relay") continue;
    const valid = !relay && !row.invalid && Number.isSafeInteger(row.tokens) && row.tokens >= 0;
    result[row.source] = { tokens: valid ? row.tokens : null,
      cost: valid && row.priced && Number.isFinite(row.cost) ? row.cost : null,
      entries: row.entries, unpriced: row.entries - row.priced };
  }
  const next = db.prepare("SELECT at FROM calls WHERE at > ? ORDER BY at LIMIT 1").get(range[1])?.at ?? null;
  if (db.prepare("SELECT total_changes() AS n").get().n === changes && db.prepare("PRAGMA data_version").get().data_version === version) {
    saved.set(range[0], { changes, version, end: range[1], next, value: result });
    if (saved.size > 4) saved.delete(saved.keys().next().value);
  }
  return copy(result);
}
module.exports = { providerUsage };
