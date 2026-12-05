"use strict";
const { DatabaseSync } = require("node:sqlite");
const { existsSync } = require("node:fs");
const { join, posix, win32 } = require("node:path");
const { openLedger } = require("./ledger.cjs");

class LedgerMissing extends Error {
  constructor() { super("Ledger not found."); this.name = "LedgerMissing"; }
}
function open(dataDir) {
  const file = join(dataDir, "usage.sqlite");
  if (!existsSync(file)) throw new LedgerMissing();
  return new DatabaseSync(file, { readOnly: true });
}
const localDay = at => {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
function selected(db, { since, until, tool } = {}) {
  return db.prepare("SELECT at, source, model, project, session, input, cached, output, cost FROM calls WHERE (input IS NOT NULL OR output IS NOT NULL OR cost IS NOT NULL) AND (? IS NULL OR source = ?)")
    .all(tool ?? null, tool ?? null).filter(row => {
      const day = localDay(row.at);
      return (!since || day >= since) && (!until || day <= until);
    });
}
function daily(db, options = {}) {
  const result = new Map();
  for (const row of selected(db, options)) {
    const day = localDay(row.at);
    const key = JSON.stringify([day, row.source, row.model]);
    const item = result.get(key) ?? { day, tool: row.source, model: row.model, input: 0, cached: 0, output: 0, cost: 0 };
    for (const field of ["input", "cached", "output", "cost"]) item[field] += row[field] ?? 0;
    result.set(key, item);
  }
  return [...result.values()].sort((a, b) => a.day.localeCompare(b.day) || a.tool.localeCompare(b.tool) || (a.model ?? "").localeCompare(b.model ?? ""));
}
function monthly(db, options = {}) {
  const result = new Map();
  for (const row of daily(db, options)) {
    const month = row.day.slice(0, 7), key = JSON.stringify([month, row.tool]);
    const item = result.get(key) ?? { month, tool: row.tool, cost: 0, tokens: 0 };
    item.cost += row.cost;
    item.tokens += row.input + row.output;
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
    const item = result.get(key) ?? { session: row.session, tool: row.source, project, started: row.at, cost: 0 };
    if (row.at < item.started) item.started = row.at;
    item.cost += row.cost ?? 0;
    result.set(key, item);
  }
  return [...result.values()].sort((a, b) => a.started.localeCompare(b.started));
}
function limits(db, { now = new Date() } = {}) {
  const values = openLedger(null, { database: db }).limits(now);
  const seats = db.prepare("SELECT seat, source, label, account FROM seats").all();
  const rows = [];
  for (const [provider, value] of Object.entries(values)) {
    if (!value) continue;
    const readings = [...value.bySeat];
    if (value.kind === "estimate") readings.unshift({ seat: null, windows: value.windows, origin: null, observedAt: null });
    for (const reading of readings) {
      const seat = seats.find(item => item.seat === reading.seat && item.source === provider);
      const account = seat?.label ?? seat?.account ?? (reading.seat ? reading.seat.slice(0, 8) : "Default");
      for (const window of reading.windows) rows.push({ provider, account, window: window.name, usedPercent: window.usedPercent,
        resetsAt: window.resetsAt, source: reading.origin, readAt: reading.observedAt, ageMs: reading.observedAt ? Math.max(0, now.getTime() - Date.parse(reading.observedAt)) : null, runOutAt: window.runOutAt });
    }
  }
  return rows;
}
module.exports = { LedgerMissing, open, daily, monthly, sessions, limits };
