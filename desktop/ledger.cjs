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
  `);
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
      const totals = db.prepare(`SELECT count(*) AS requests, sum(input) AS input,
        sum(cached) AS cached, sum(output) AS output, sum(reasoning) AS reasoning,
        count(input) AS metered FROM calls WHERE at >= ? AND endpoint != '/v1/models'
        AND endpoint NOT LIKE '/v1/models/%'`).get(since);
      return {
        totals,
        clients: db.prepare("SELECT id,name FROM clients ORDER BY name").all(),
        calls: db.prepare(`SELECT at,client,endpoint,model,status,milliseconds,input,cached,output,reasoning
          FROM calls ORDER BY id DESC LIMIT 100`).all(),
        official: JSON.parse(db.prepare("SELECT value FROM saved WHERE name = 'report'").get()?.value ?? "null"),
      };
    },
    saveReport(report) {
      db.prepare("INSERT OR REPLACE INTO saved(name,value) VALUES('report',?)").run(JSON.stringify(report));
    },
    clearReport() { db.prepare("DELETE FROM saved WHERE name = 'report'").run(); },
    close() { db.close(); },
  };
}

module.exports = { openLedger };
