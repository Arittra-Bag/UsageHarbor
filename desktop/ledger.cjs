"use strict";
const { DatabaseSync } = require("node:sqlite");
const { randomBytes, createHash } = require("node:crypto");

function digest(token) {
  return createHash("sha256").update(token).digest("hex");
}

function openLedger(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS clients (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
      digest TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS calls (id INTEGER PRIMARY KEY, at TEXT NOT NULL, client TEXT,
      endpoint TEXT NOT NULL, model TEXT, status INTEGER NOT NULL, milliseconds INTEGER NOT NULL,
      input INTEGER, cached INTEGER, output INTEGER, reasoning INTEGER);
    CREATE TABLE IF NOT EXISTS saved (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS prices (model TEXT PRIMARY KEY, input REAL NOT NULL,
      cached REAL, output REAL NOT NULL);
  `);
  // USD per 1M tokens. Cached tokens are part of input, and reasoning tokens are part of output.
  // Embeddings report input only, including calls already stored with NULL output.
  const BILLABLE_OUTPUT = `CASE WHEN c.endpoint = '/v1/embeddings' THEN 0 ELSE c.output END`;
  const COST = `CASE WHEN p.model IS NULL OR c.input IS NULL THEN NULL ELSE
    ((c.input - coalesce(c.cached, 0)) * p.input + coalesce(c.cached, 0) * coalesce(p.cached, p.input)
    + (${BILLABLE_OUTPUT}) * p.output) / 1000000.0 END`;
  const COUNTED_ENDPOINT = "c.endpoint != '/v1/models' AND c.endpoint NOT LIKE '/v1/models/%'";
  const record = db.prepare(`
    INSERT INTO calls (at,client,endpoint,model,status,milliseconds,input,cached,output,reasoning)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `);
  return {
    addClient(name) {
      if (typeof name !== "string" || !name.trim() || name.trim().length > 48) {
        throw new Error("Use a client name between 1 and 48 characters.");
      }
      name = name.trim();
      if (db.prepare("SELECT 1 FROM clients WHERE name = ?").get(name)) {
        throw new Error("A client already uses this name.");
      }
      const token = "uh_" + randomBytes(32).toString("base64url");
      db.prepare("INSERT INTO clients(name,digest) VALUES(?,?)").run(name, digest(token));
      return { name, token };
    },
    lookupClient(token) {
      if (typeof token !== "string" || !/^uh_[A-Za-z0-9_-]{43}$/.test(token)) return null;
      return db.prepare("SELECT name FROM clients WHERE digest = ?").get(digest(token))?.name ?? null;
    },
    removeClient(id) {
      if (!Number.isSafeInteger(id) || id < 1) throw new Error("Unknown client.");
      db.prepare("DELETE FROM clients WHERE id = ?").run(id);
    },
    record(entry) {
      record.run(entry.at, entry.client, entry.endpoint, entry.model, entry.status, entry.milliseconds,
        entry.input, entry.cached, entry.output, entry.reasoning);
    },
    report(now = new Date()) {
      const since = new Date(now.getTime() - 7 * 86400000).toISOString();
      const totals = db.prepare(`SELECT count(*) AS requests, sum(c.input) AS input,
        sum(c.cached) AS cached, sum(c.output) AS output, sum(c.reasoning) AS reasoning,
        count(c.input) AS metered, sum(${COST}) AS cost, count(c.input) - count(${COST}) AS unpriced
        FROM calls c LEFT JOIN prices p ON p.model = c.model WHERE c.at >= ? AND ${COUNTED_ENDPOINT}`).get(since);
      return {
        totals,
        clients: db.prepare(`SELECT k.id, k.name, count(c.id) AS requests, sum(${COST}) AS cost
          FROM clients k LEFT JOIN calls c ON c.client = k.name AND c.at >= ? AND ${COUNTED_ENDPOINT}
          LEFT JOIN prices p ON p.model = c.model GROUP BY k.id ORDER BY k.name`).all(since),
        calls: db.prepare(`SELECT c.at,c.client,c.endpoint,c.model,c.status,c.milliseconds,c.input,c.cached,
          c.output,c.reasoning,${COST} AS cost FROM calls c LEFT JOIN prices p ON p.model = c.model
          ORDER BY c.id DESC LIMIT 100`).all(),
        prices: db.prepare(`SELECT m.model, p.input, p.cached, p.output FROM
          (SELECT DISTINCT model FROM calls WHERE model IS NOT NULL AND input IS NOT NULL UNION SELECT model FROM prices) m
          LEFT JOIN prices p ON p.model = m.model ORDER BY m.model`).all(),
        official: JSON.parse(db.prepare("SELECT value FROM saved WHERE name = 'report'").get()?.value ?? "null"),
      };
    },
    saveReport(report) {
      db.prepare("INSERT OR REPLACE INTO saved(name,value) VALUES('report',?)").run(JSON.stringify(report));
    },
    clearReport() { db.prepare("DELETE FROM saved WHERE name = 'report'").run(); },
    savePrice(model, input, cached, output) {
      if (typeof model !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_:.-]{0,127}$/.test(model)) throw new Error("Unknown model.");
      if (input === null && output === null && cached === null) {
        db.prepare("DELETE FROM prices WHERE model = ?").run(model);
        return;
      }
      const valid = value => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 10000;
      if (!valid(input) || !valid(output) || (cached !== null && !valid(cached))) {
        throw new Error("Enter prices between 0 and 10,000 USD per 1M tokens. Cached input is optional.");
      }
      db.prepare("INSERT OR REPLACE INTO prices(model,input,cached,output) VALUES(?,?,?,?)").run(model, input, cached, output);
    },
    close() { db.close(); },
  };
}

module.exports = { openLedger };
