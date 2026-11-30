"use strict";
const { DatabaseSync } = require("node:sqlite");
const { randomBytes, createHash } = require("node:crypto");

function digest(token) {
  return createHash("sha256").update(token).digest("hex");
}

const DAY = 86400000;
// Cantelli's inequality: P(X - mean >= k*sd) <= 1 / (1 + k^2). k = sqrt(39) bounds each tail at 2.5%.
const CANTELLI_K = Math.sqrt(39);
const FORECAST_DAYS = 56;

// Smallest set of rows, by cost, that reaches 80% of the total.
function pareto(rows) {
  const total = rows.reduce((sum, row) => sum + row.cost, 0);
  let running = 0;
  return rows.map(row => {
    const vital = total > 0 && running < 0.8 * total;
    running += row.cost;
    return { ...row, share: total > 0 ? row.cost / total : 0, cumulative: total > 0 ? running / total : 0, vital };
  });
}

// Next-7-day spend from 56 full UTC days. With 56 days, simulated coverage of the range stayed at or above 95%
// for steady, heavy-tailed, idle-heavy and multi-week bursty usage.
function forecast(daily) {
  if (daily.length < FORECAST_DAYS) return null;
  const n = daily.length;
  const mean = daily.reduce((sum, value) => sum + value, 0) / n;
  const sd = Math.sqrt(daily.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1));
  const spread = CANTELLI_K * sd * Math.sqrt(7 + 49 / n);
  return { expected: 7 * mean, low: Math.max(0, 7 * mean - spread), high: 7 * mean + spread };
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
    CREATE INDEX IF NOT EXISTS calls_at ON calls(at);
    CREATE INDEX IF NOT EXISTS calls_model ON calls(model) WHERE input IS NOT NULL;
    CREATE INDEX IF NOT EXISTS calls_client_at ON calls(client, at);
  `);
  // Ledgers created before budgets have no daily_cap column.
  if (!db.prepare("PRAGMA table_info(clients)").all().some(column => column.name === "daily_cap")) {
    db.exec("ALTER TABLE clients ADD COLUMN daily_cap REAL");
  }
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
  const tokens = (price, row) => ((row.input - row.cached) * price.input
    + row.cached * (price.cached ?? price.input) + row.output * price.output) / 1000000;

  function insights(since, now) {
    const byModel = db.prepare(`SELECT c.model AS name, sum(${COST}) AS cost, sum(c.input) AS input,
      sum(coalesce(c.cached, 0)) AS cached, sum(${BILLABLE_OUTPUT}) AS output FROM calls c JOIN prices p ON p.model = c.model
      WHERE c.at >= ? AND (${COST}) IS NOT NULL GROUP BY c.model ORDER BY cost DESC`).all(since);
    const byClient = db.prepare(`SELECT coalesce(c.client, 'Unknown') AS name, sum(${COST}) AS cost FROM calls c
      JOIN prices p ON p.model = c.model WHERE c.at >= ? AND (${COST}) IS NOT NULL
      GROUP BY c.client ORDER BY cost DESC`).all(since);
    const cache = db.prepare(`SELECT sum(c.input) AS input, sum(c.cached) AS cached,
      sum(coalesce(c.cached, 0) * (p.input - coalesce(p.cached, p.input))) / 1000000.0 AS saved
      FROM calls c JOIN prices p ON p.model = c.model WHERE c.at >= ? AND (${COST}) IS NOT NULL`).get(since);
    const prices = db.prepare("SELECT model, input, cached, output FROM prices").all();
    const top = byModel[0];
    const whatIf = top ? prices.filter(price => price.model !== top.name)
      .map(price => ({ model: price.model, cost: tokens(price, top) }))
      .map(row => ({ ...row, change: top.cost > 0 ? row.cost / top.cost - 1 : null }))
      .sort((a, b) => a.cost - b.cost) : [];
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return { models: pareto(byModel.map(({ name, cost }) => ({ name, cost }))), clients: pareto(byClient),
      cache: { rate: cache.input ? (cache.cached ?? 0) / cache.input : null, saved: cache.saved },
      whatIf: top ? { model: top.name, cost: top.cost, alternatives: whatIf } : null,
      ...forecastFor(today, prices), forecastDays: FORECAST_DAYS };
  }

  // The forecast reads only complete UTC days, so it changes only when the day rolls over, a price changes
  // or a call lands before today (a backdated row or a clock moved back), which record() checks.
  let forecastCache = { key: null, todayISO: null, value: null };
  const budgets = new Map();
  function forecastFor(today, prices) {
    const key = today + JSON.stringify(prices);
    if (forecastCache.key === key) return forecastCache.value;
    const start = today - FORECAST_DAYS * DAY;
    const todayISO = new Date(today).toISOString();
    const first = db.prepare(`SELECT min(c.at) AS at FROM calls c JOIN prices p ON p.model = c.model
      WHERE c.at < ? AND (${COST}) IS NOT NULL`).get(todayISO).at;
    const days = db.prepare(`SELECT substr(c.at, 1, 10) AS day, sum(${COST}) AS cost,
      count(*) - count(${COST}) AS unpriced FROM calls c LEFT JOIN prices p ON p.model = c.model
      WHERE c.at >= ? AND c.at < ? AND (c.input IS NOT NULL OR c.output IS NOT NULL) GROUP BY day`)
      .all(new Date(start).toISOString(), todayISO);
    const forecastUnpriced = days.reduce((total, day) => total + day.unpriced, 0);
    const costs = new Map(days.map(row => [row.day, row.cost]));
    const historyDays = first ? Math.max(0, Math.floor((today - Date.parse(first.slice(0, 10))) / DAY)) : 0;
    const daily = historyDays >= FORECAST_DAYS && forecastUnpriced === 0 ? Array.from({ length: FORECAST_DAYS },
      (_, i) => costs.get(new Date(start + i * DAY).toISOString().slice(0, 10)) ?? 0) : [];
    const value = { forecast: forecast(daily), forecastUnpriced, historyDays: Math.min(historyDays, FORECAST_DAYS) };
    forecastCache = { key, todayISO, value };
    return value;
  }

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
      budgets.clear();
    },
    record(entry) {
      if (forecastCache.todayISO !== null && entry.at < forecastCache.todayISO) forecastCache = { key: null, todayISO: null, value: null };
      record.run(entry.at, entry.client, entry.endpoint, entry.model, entry.status, entry.milliseconds,
        entry.input, entry.cached, entry.output, entry.reasoning);
    },
    // Spend over the last 24 hours against the client's daily cap. Only priced calls can be counted.
    // The relay calls this before every billable call. Summing a busy client's day takes tens of ms on a
    // synchronous database, so each client's result is reused within the same second.
    budget(client, now = new Date()) {
      const second = Math.floor(now.getTime() / 1000);
      const hit = budgets.get(client);
      if (hit && hit.second === second) return hit.value;
      const value = this.measureBudget(client, now);
      budgets.set(client, { second, value });
      return value;
    },
    measureBudget(client, now) {
      const cap = db.prepare("SELECT daily_cap FROM clients WHERE name = ?").get(client)?.daily_cap ?? null;
      if (cap === null) return null;
      const spend = db.prepare(`SELECT coalesce(sum(${COST}), 0) AS spent, count(c.input) - count(${COST}) AS unpriced
        FROM calls c LEFT JOIN prices p ON p.model = c.model WHERE c.client = ? AND c.at >= ? AND ${COUNTED_ENDPOINT}`)
        .get(client, new Date(now.getTime() - DAY).toISOString());
      return { cap, spent: spend.spent, unpriced: spend.unpriced };
    },
    setCap(id, value) {
      if (!Number.isSafeInteger(id) || id < 1) throw new Error("Unknown client.");
      if (value !== null && !(typeof value === "number" && Number.isFinite(value) && value >= 0.01 && value <= 100000)) {
        throw new Error("Enter a daily cap between $0.01 and $100,000, or leave it blank for no cap.");
      }
      db.prepare("UPDATE clients SET daily_cap = ? WHERE id = ?").run(value, id);
      budgets.clear();
    },
    report(now = new Date()) {
      // Same window as the OpenAI report: today's UTC day so far plus the six full UTC days before it.
      const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 6 * DAY).toISOString();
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
        insights: insights(since, now),
        budgets: Object.fromEntries(db.prepare("SELECT name FROM clients WHERE daily_cap IS NOT NULL").all()
          .map(({ name }) => [name, this.budget(name, now)])),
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
        budgets.clear();
        return;
      }
      const valid = value => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 10000;
      if (!valid(input) || !valid(output) || (cached !== null && !valid(cached))) {
        throw new Error("Enter prices between 0 and 10,000 USD per 1M tokens. Cached input is optional.");
      }
      db.prepare("INSERT OR REPLACE INTO prices(model,input,cached,output) VALUES(?,?,?,?)").run(model, input, cached, output);
      budgets.clear();
    },
    close() { db.close(); },
  };
}

module.exports = { openLedger, forecast, pareto };
