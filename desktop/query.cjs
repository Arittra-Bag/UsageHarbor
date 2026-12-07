"use strict";
const { existsSync } = require("node:fs");
const { join, posix, win32 } = require("node:path");
const { serverClause, countExclusion, includeAccount } = require("./server-report.cjs");

class LedgerMissing extends Error {
  constructor() { super("Ledger not found."); this.name = "LedgerMissing"; }
}
function open(dataDir) {
  const file = join(dataDir, "usage.sqlite");
  if (!existsSync(file)) throw new LedgerMissing();
  const db = new (require("node:sqlite").DatabaseSync)(file, { readOnly: true });
  try {
    const required = {
      calls: ["source", "agent", "account", "via", "seat", "granularity"],
      limit_history: ["origin", "observed_at", "seat"],
      seats: ["seat", "source", "account", "label"],
      seat_limits: ["source", "seat", "is_default", "value"],
      rollup: ["at", "source", "cost", "calls", "unpriced"],
    };
    for (const [table, names] of Object.entries(required)) {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name);
      if (names.some(name => !columns.includes(name))) throw new Error("Open Usage Harbor once to update its data.");
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
const localDay = at => {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
function addTokens(a, b) {
  if (!Number.isSafeInteger(a) || a < 0 || !Number.isSafeInteger(b) || b < 0 || !Number.isSafeInteger(a + b)) {
    throw new Error("Token count is invalid or exceeds the safe integer range.");
  }
  return a + b;
}
function validateRow(row) {
  for (const field of ["input", "cached", "cache_write", "cache_write_1h", "output", "reasoning"]) {
    if (row[field] !== null) addTokens(0, row[field]);
  }
  if (row.cost !== null && !Number.isFinite(row.cost)) throw new Error("Cost is not finite.");
}
function callsQuery(db, { since, until, tool }, columns, { sql, values }) {
  const from = since ? new Date(Date.parse(since) - 86400000).toISOString() : null;
  const to = until && until < "9999-12-30" ? new Date(Date.parse(until) + 2 * 86400000).toISOString() : null;
  const statement = db.prepare(`SELECT ${columns} FROM calls
    WHERE (input IS NOT NULL OR output IS NOT NULL OR cost IS NOT NULL OR cached > 0 OR cache_write > 0 OR cache_write_1h > 0 OR reasoning > 0)
    AND (? IS NULL OR source = ?) AND (? IS NULL OR at >= ?) AND (? IS NULL OR at < ?)${sql}`);
  return { statement, bindings: [tool ?? null, tool ?? null, from, from, to, to, ...values] };
}

function withinLocalDays(at, since, until) {
  const day = localDay(at);
  // Five-digit local years sort before four-digit years as strings.
  const afterMaxYear = /^\d{5,}-/.test(day);
  return (!since || afterMaxYear || day >= since) && (!until || (!afterMaxYear && day <= until));
}

function* selected(db, options) {
  const { since, until, server, onCall } = options;
  const columns = `at, source, model, project, session, input, cached, cache_write, cache_write_1h, output, reasoning, cost${server ? ", account, granularity" : onCall ? ", account" : ""}`;
  const { statement, bindings } = callsQuery(db, options, columns, serverClause(server));
  for (const row of statement.iterate(...bindings)) {
    if (withinLocalDays(row.at, since, until) && includeAccount(server, row.account, row.granularity)) {
      validateRow(row);
      yield row;
    }
  }
}

function countLimitExclusions(db, options) {
  const { server } = options;
  const clause = serverClause(server, { unknownOnly: true });
  if (!options.since && !options.until) {
    const columns = "count(*) FILTER (WHERE granularity IS NOT 'session') AS count, count(*) FILTER (WHERE granularity = 'session') AS sessionSummaries";
    const { statement, bindings } = callsQuery(db, options, columns, clause);
    const { count, sessionSummaries } = statement.get(...bindings);
    server.excluded.count = count;
    if (sessionSummaries) server.excluded.sessionSummaries = sessionSummaries;
    return;
  }
  const { statement, bindings } = callsQuery(db, options, "at, granularity", clause);
  for (const row of statement.iterate(...bindings)) {
    if (withinLocalDays(row.at, options.since, options.until)) countExclusion(server.excluded, row.granularity);
  }
}

function addCost(item, cost, unpriced = cost === null ? 1 : 0) {
  if (cost !== null) {
    const sum = (item.cost ?? 0) + cost;
    if (!Number.isFinite(sum)) throw new Error("Cost total is not finite.");
    item.cost = sum;
  }
  item.unpriced += unpriced;
  item.partial = item.cost !== null && item.unpriced > 0;
}
function daily(db, options = {}) {
  const result = new Map();
  for (const row of selected(db, options)) {
    const day = localDay(row.at);
    const key = JSON.stringify([day, row.source, row.model]);
    const item = result.get(key) ?? { day, tool: row.source, model: row.model, input: 0, cached: 0, output: 0, cost: null, unpriced: 0, partial: false };
    for (const field of ["input", "cached", "output"]) {
      if (row[field] === null) {
        const missing = `missing${field[0].toUpperCase()}${field.slice(1)}`;
        item[missing] = addTokens(item[missing] ?? 0, 1);
      } else item[field] = addTokens(item[field], row[field]);
    }
    for (const [column, field] of [["cache_write", "cacheWrite"], ["cache_write_1h", "cacheWrite1h"], ["reasoning", "reasoning"]]) {
      if (row[column] > 0) item[field] = addTokens(item[field] ?? 0, row[column]);
    }
    addCost(item, row.cost);
    result.set(key, item);
    options.onCall?.(row, key);
  }
  return [...result.values()].sort((a, b) => a.day.localeCompare(b.day) || a.tool.localeCompare(b.tool) || (a.model ?? "").localeCompare(b.model ?? ""));
}
function monthly(db, options = {}) {
  const result = new Map();
  for (const row of daily(db, options)) {
    const month = row.day.slice(0, 7), key = JSON.stringify([month, row.tool]);
    const item = result.get(key) ?? { month, tool: row.tool, cost: null, tokens: 0, unpriced: 0, partial: false };
    addCost(item, row.cost, row.unpriced);
    item.tokens = addTokens(item.tokens, addTokens(row.input, row.output));
    for (const field of ["missingInput", "missingOutput", "cacheWrite", "cacheWrite1h", "reasoning"]) {
      if (row[field]) item[field] = addTokens(item[field] ?? 0, row[field]);
    }
    result.set(key, item);
  }
  return [...result.values()];
}
function sessions(db, options = {}) {
  const result = new Map();
  for (const row of selected(db, options)) {
    if (!row.session) continue;
    const key = JSON.stringify([row.source, row.session]);
    const project = row.project ? posix.basename(win32.basename(row.project)) : null;
    const item = result.get(key) ?? { session: row.session, tool: row.source, project, started: row.at, cost: null, unpriced: 0, partial: false };
    if (row.at < item.started) item.started = row.at;
    if (!item.project && project) item.project = project;
    addCost(item, row.cost);
    result.set(key, item);
  }
  return [...result.values()].sort((a, b) => a.started.localeCompare(b.started));
}
function limitRow(provider, account, reading, window, now) {
  return {
    provider, account, window: window.name, usedPercent: window.usedPercent, resetsAt: window.resetsAt,
    source: reading.origin, readAt: reading.observedAt, kind: reading.kind, start: window.start, end: window.resetsAt,
    cost: reading.cost ?? null, calls: reading.calls ?? null, usedSince: reading.usedSince ?? false,
    used: window.used ?? null, entitlement: window.entitlement ?? null, unlimited: window.unlimited ?? false,
    ageMs: reading.observedAt ? Math.max(0, now.getTime() - Date.parse(reading.observedAt)) : null,
    runOutAt: reading.usedSince ? null : window.runOutAt,
    // A folder log with no verified account. Verified readings carry no such key.
    ...(reading.unverified ? { unverified: true } : {}),
  };
}
function limits(db, options = {}) {
  const { now = new Date(), server, within } = options;
  if (server) countLimitExclusions(db, options);
  const ledger = require("./ledger.cjs").openLedger(null, { database: db });
  if (server?.id) {
    const values = ledger.serverLimits([{ id: server.id, label: server.label }], now);
    return Object.entries(values).flatMap(([provider, readings]) => readings.flatMap(reading =>
      reading.windows.map(window => limitRow(provider, server.label, reading, window, now))))
      .filter(row => !within || within(row));
  }
  const values = ledger.limits(now);
  const seats = db.prepare("SELECT seat, source, label, account FROM seats").all();
  const rows = [];
  for (const [provider, value] of Object.entries(values)) {
    if (!value) continue;
    const readings = [...value.bySeat];
    if (value.kind === "estimate") readings.unshift({ seat: null, windows: value.windows, origin: null, observedAt: null, kind: value.kind, cost: value.cost, calls: value.calls });
    for (const reading of readings) {
      const seat = seats.find(item => item.seat === reading.seat && item.source === provider);
      if (server && !server.selected.has(seat?.account ?? null)) continue;
      const account = seat?.label ?? seat?.account ?? (reading.seat ? reading.seat.slice(0, 8) : "Default");
      for (const window of reading.windows) {
        const row = limitRow(provider, account, reading, window, now);
        if (!within || within(row)) rows.push(row);
      }
    }
  }
  return rows;
}
module.exports = { LedgerMissing, open, daily, monthly, sessions, limits };
