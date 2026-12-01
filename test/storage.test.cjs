"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { openLedger, forecast, pareto } = require("../desktop/ledger.cjs");

test("pareto marks the smallest set reaching 80% of cost", () => {
  const rows = pareto([{ name: "a", cost: 70 }, { name: "b", cost: 15 }, { name: "c", cost: 10 }, { name: "d", cost: 5 }]);
  assert.deepEqual(rows.map(row => row.vital), [true, true, false, false]);
  assert.deepEqual(rows.map(row => row.cumulative), [0.7, 0.85, 0.95, 1]);
  assert.deepEqual(pareto([{ name: "zero", cost: 0 }]).map(row => row.vital), [false]);
});

test("forecast matches the Cantelli range and needs 56 days", () => {
  assert.equal(forecast(Array(55).fill(1)), null);
  // Expected values computed independently in Wolfram Language for Mod[i, 7], i = 0..55.
  const result = forecast(Array.from({ length: 56 }, (_, i) => i % 7));
  assert.equal(result.expected, 21);
  assert.equal(result.low, 0);
  assert.ok(Math.abs(result.high - 56.367165049468746) < 1e-9);
});

// Stand-in pricer: $1 per 1M input and output tokens, cache reads save $0.50 per 1M.
const pricer = row => ({ cost: row.input === null ? row.knownCost : (row.input + (row.output ?? 0)) / 1e6, saved: (row.cached ?? 0) / 2e6 });

function row(fields) {
  return { source: "claude-code", extId: null, at: "2026-11-29T12:00:00.000Z", provider: "anthropic", model: "claude-x",
    client: "Claude Code", project: null, branch: null, session: null, endpoint: "claude-code", status: 200, milliseconds: null,
    input: 1_000_000, cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0, reasoning: null, speed: null, geo: null,
    keyHint: null, knownCost: null, ...fields };
}

function priced(t) {
  const ledger = openLedger(":memory:");
  t.after(() => ledger.close());
  ledger.setPricer(pricer);
  return ledger;
}

test("migrates a 1.0.3 ledger in place without losing rows", t => {
  const temp = mkdtempSync(join(tmpdir(), "harbor-migrate-"));
  const filename = join(temp, "usage.sqlite");
  // The exact 1.0.3 schema, including the later daily_cap column.
  const old = new DatabaseSync(filename);
  old.exec(`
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
    ALTER TABLE clients ADD COLUMN daily_cap REAL;
  `);
  old.prepare("INSERT INTO clients (name, digest, daily_cap) VALUES (?, ?, ?)").run("codex", "d1", 5);
  old.prepare("INSERT INTO clients (name, digest, daily_cap) VALUES (?, ?, ?)").run("script", "d2", null);
  old.prepare("INSERT INTO prices VALUES ('gpt-old', 2, 0.5, 8)").run();
  old.prepare("INSERT INTO saved VALUES ('report', '{\"costs\":[]}')").run();
  const insert = old.prepare(`INSERT INTO calls (at, client, endpoint, model, status, milliseconds, input, cached, output, reasoning)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const rows = [
    ["2026-11-20T10:00:00.000Z", "codex", "/v1/responses", "gpt-old", 200, 900, 1000, 400, 50, 10],
    ["2026-11-21T10:00:00.000Z", "script", "/v1/embeddings", "embed", 200, 30, 500, null, null, null],
    ["2026-11-22T10:00:00.000Z", "codex", "/v1/models", null, 200, 5, null, null, null, null],
    ["2026-11-23T10:00:00.000Z", null, "/v1/responses", "gpt-old", 429, 2, null, null, null, null],
  ];
  for (const values of rows) insert.run(...values);
  old.close();

  let ledger = openLedger(filename);
  t.after(() => { ledger.close(); rmSync(temp, { force: true, recursive: true }); });
  assert.equal(ledger.migrated, true);
  ledger.close();
  ledger = openLedger(filename);
  assert.equal(ledger.migrated, false);
  // An upgrade that stopped before its first full reprice still owes one on the next launch.
  assert.equal(ledger.needsReprice(), true);
  ledger.setPricer(pricer);
  ledger.reprice(["gpt-old"]);
  assert.equal(ledger.needsReprice(), true);
  ledger.reprice();
  assert.equal(ledger.needsReprice(), false);
  const db = new DatabaseSync(filename, { readOnly: true });
  const stored = db.prepare(`SELECT id, source, provider, at, client, endpoint, model, status, milliseconds, input, cached, output,
    reasoning FROM calls ORDER BY id`).all().map(value => ({ ...value }));
  assert.deepEqual(stored, rows.map(([at, client, endpoint, model, status, milliseconds, input, cached, output, reasoning], i) =>
    ({ id: i + 1, source: "relay", provider: "openai", at, client, endpoint, model, status, milliseconds, input, cached, output, reasoning })));
  // The token table stays for a downgrade, its caps live on by client name.
  assert.equal(db.prepare("SELECT count(*) AS n FROM clients").get().n, 2);
  db.close();
  assert.deepEqual(ledger.caps().map(cap => ({ ...cap })), [{ client: "codex", daily: 5 }]);
  assert.deepEqual(ledger.prices().map(price => ({ ...price })), [{ model: "gpt-old", input: 2, cached: 0.5, output: 8 }]);
  assert.deepEqual(ledger.official(), { costs: [] });
  // Old rows get prices on the first reprice.
  ledger.setPricer(pricer);
  ledger.reprice();
  const report = ledger.report({ now: new Date("2026-11-24T00:00:00.000Z"), days: 7, timeZone: "UTC" });
  assert.equal(report.totals.calls, 2);
  assert.ok(Math.abs(report.totals.cost - (1050 + 500) / 1e6) < 1e-12);
  assert.deepEqual(report.tools.map(tool => tool.id).sort(), ["relay:codex", "relay:script"]);
});

test("upserts on ext_id: the first row keeps tokens, later rows only fill project, branch and session", t => {
  const ledger = priced(t);
  // The relay sees the call first, then the Claude Code log has the same message id with attribution.
  assert.equal(ledger.insert([row({ source: "relay", extId: "msg_1", client: "Claude Code", endpoint: "/anthropic/v1/messages",
    session: "relay-session", keyHint: "…a1b2", input: 2_000_000 })]), 1);
  assert.equal(ledger.insert([row({ extId: "msg_1", project: "harbor", branch: "main", session: "log-session", input: 9_000_000 }),
    row({ extId: "msg_1", project: "other", branch: "dev" }), row({ extId: "msg_2", project: "harbor", session: "log-session" })]), 1);
  const report = ledger.report({ now: new Date("2026-11-29T13:00:00.000Z"), days: 1, timeZone: "UTC" });
  // The duplicate counts once, with the relay's tokens.
  assert.equal(report.totals.calls, 2);
  assert.equal(report.totals.cost, 3);
  assert.deepEqual(report.projects.map(project => [project.name, project.cost, project.bySource]), [["harbor", 3, { relay: 2, "claude-code": 1 }]]);
  assert.deepEqual(report.sessions.map(session => [session.source, session.id, session.folder, session.branch, session.cost]).sort(),
    [["claude-code", "log-session", "harbor", null, 1], ["relay", "relay-session", "harbor", "main", 2]]);
  assert.deepEqual(report.tools.map(tool => [tool.id, tool.calls]).sort(), [["claude-code", 1], ["relay:Claude Code", 1]]);
  assert.equal(ledger.recent()[0].keyHint, "…a1b2");
});

test("drops malformed rows and normalizes timestamps", t => {
  const ledger = priced(t);
  assert.equal(ledger.insert([null, row({ source: "elsewhere" }), row({ at: "yesterday" }), row({ at: "2026-11-29T12:00:00Z", input: -5, output: 1.5 })]), 1);
  const report = ledger.report({ now: new Date("2026-11-29T13:00:00.000Z"), days: 1, timeZone: "UTC" });
  // Invalid token counts become unknown, so the row has no price.
  assert.equal(report.totals.unpriced, 0);
  assert.equal(report.totals.calls, 0);
});

test("prices on insert, reprices every row in one pass, and falls back to known cost", t => {
  const ledger = openLedger(":memory:");
  t.after(() => ledger.close());
  const now = new Date("2026-11-29T13:00:00.000Z");
  const options = { now, days: 1, timeZone: "UTC" };
  // Without a pricer only the source's own cost counts.
  ledger.insert([row({ source: "opencode", client: "OpenCode", knownCost: 0.25 }), row({ extId: "msg_a" })]);
  assert.equal(ledger.report(options).totals.cost, 0.25);
  assert.equal(ledger.report(options).totals.unpriced, 1);
  ledger.setPricer(row => row.knownCost !== null ? { cost: row.knownCost, saved: null } : pricer(row));
  ledger.insert([row({ extId: "msg_b", cached: 500_000 })]);
  assert.equal(ledger.report(options).totals.cost, 1.25);
  ledger.reprice();
  let report = ledger.report(options);
  assert.equal(report.totals.cost, 2.25);
  assert.equal(report.totals.unpriced, 0);
  assert.equal(report.totals.saved, 0.25);
  assert.equal(report.insights.cacheRate, 500_000 / 3_000_000);
  // A throwing pricer leaves known costs and no estimate.
  ledger.setPricer(() => { throw new Error("catalog missing"); });
  ledger.reprice();
  report = ledger.report(options);
  assert.equal(report.totals.cost, 0.25);
  assert.equal(report.totals.unpriced, 2);
  assert.deepEqual(report.prices.unpriced.map(model => ({ ...model })), [{ model: "claude-x", calls: 2 }]);
});

test("commitImport stores rows, read positions and limits together or not at all", t => {
  const ledger = priced(t);
  const limits = { codex: { at: "2026-11-29T11:00:00.000Z", plan: "plus", primary: { used_percent: 42.5, window_minutes: 300, resets_at: 1795968000 } } };
  assert.equal(ledger.commitImport({ rows: [row({ extId: "msg_1" }), row({ extId: "msg_1" })], states: { "claude-code:/a.jsonl": { offset: 120, size: 120 } }, limits }), 1);
  assert.deepEqual(ledger.getStates(), { "claude-code:/a.jsonl": { offset: 120, size: 120 } });
  // A failure part way rolls back the rows too.
  assert.throws(() => ledger.commitImport({ rows: [row({ extId: "msg_2" })], states: { bad: { offset: 1n } } }));
  assert.deepEqual(ledger.getStates(), { "claude-code:/a.jsonl": { offset: 120, size: 120 } });
  const report = ledger.report({ now: new Date("2026-11-29T13:00:00.000Z"), days: 1, timeZone: "UTC" });
  assert.equal(report.totals.calls, 1);
  assert.deepEqual(report.limits.codex, { usedPercent: 42.5, windowMinutes: 300, resetsAt: "2026-11-29T16:00:00.000Z", plan: "plus", at: "2026-11-29T11:00:00.000Z",
    windows: [{ usedPercent: 42.5, windowMinutes: 300, resetsAt: "2026-11-29T16:00:00.000Z", name: "5 hour" }] });
  // Once the window has reset, the old percentage is hidden until Codex logs a new one.
  assert.equal(ledger.report({ now: new Date("2026-11-29T16:00:00.000Z"), days: 1, timeZone: "UTC" }).limits.codex, null);
});

test("report buckets follow the time zone across a DST change", t => {
  const ledger = priced(t);
  const at = (iso, extId) => row({ at: iso, extId, input: 1_000_000 });
  ledger.insert([
    at("2026-11-01T03:59:00.000Z", "a"), // Oct 31 23:59 EDT
    at("2026-11-01T04:00:00.000Z", "b"), // Nov 1 00:00 EDT
    at("2026-11-01T05:30:00.000Z", "c"), // Nov 1 01:30 EDT
    at("2026-11-01T06:30:00.000Z", "d"), // Nov 1 01:30 EST, the repeated hour
    at("2026-11-02T04:30:00.000Z", "e"), // Nov 1 23:30 EST
  ]);
  const timeZone = "America/New_York";
  const hours = ledger.report({ now: new Date("2026-11-01T20:00:00.000Z"), days: 1, timeZone }).series;
  assert.equal(hours.unit, "hour");
  // The day the clocks fall back has 25 hours, and 01:00 appears twice.
  assert.equal(hours.buckets.length, 25);
  assert.deepEqual(hours.buckets.slice(0, 4).map(bucket => [bucket.label, bucket.start, bucket.total]), [
    ["00:00", "2026-11-01T04:00:00.000Z", 1], ["01:00", "2026-11-01T05:00:00.000Z", 1],
    ["01:00", "2026-11-01T06:00:00.000Z", 1], ["02:00", "2026-11-01T07:00:00.000Z", 0]]);
  assert.equal(hours.buckets.at(-1).label, "23:00");
  const now = new Date("2026-11-02T12:00:00.000Z");
  const report = ledger.report({ now, days: 7, timeZone });
  assert.deepEqual(report.series.buckets.slice(-3).map(bucket => [bucket.label, bucket.start, bucket.total, bucket.bySource["claude-code"]]), [
    ["2026-10-31", "2026-10-31T04:00:00.000Z", 1, 1], ["2026-11-01", "2026-11-01T04:00:00.000Z", 4, 4], ["2026-11-02", "2026-11-02T05:00:00.000Z", 0, 0]]);
  assert.equal(report.calendar.length, 182);
  assert.deepEqual(report.calendar.at(-1), { day: "2026-11-02", cost: 0 });
  assert.deepEqual(report.calendar.at(-2), { day: "2026-11-01", cost: 4 });
  // Oct 31 2026 is a Saturday (row 5), Nov 1 a Sunday (row 6).
  assert.equal(report.rhythm[5][23], 0.2);
  assert.equal(report.rhythm[6][1], 0.4);
  assert.equal(report.insights.longestStreak, 2);
  assert.deepEqual(report.insights.biggestDay, { day: "2026-11-01", cost: 4 });
  assert.deepEqual(report.insights.busiest, { from: 22, to: 2, share: 1 });
  // Half hour zones split at the local midnight, not the UTC hour.
  const india = ledger.report({ now, days: 7, timeZone: "Asia/Kolkata" });
  assert.deepEqual(india.series.buckets.slice(-3).map(bucket => [bucket.label, bucket.total]), [["2026-10-31", 0], ["2026-11-01", 4], ["2026-11-02", 1]]);
  assert.equal(india.series.buckets.at(-1).start, "2026-11-01T18:30:00.000Z");
  assert.equal(india.totals.previousCost, 0);
  assert.equal(ledger.report({ now, days: 1, timeZone }).totals.previousCost, 4);
});

test("daily caps count relay spend over 24 hours and reuse a sum within one second", t => {
  const ledger = priced(t);
  assert.throws(() => ledger.setCap("codex", 0), /between \$0.01 and \$100,000/);
  assert.throws(() => ledger.setCap("codex", Number.NaN), /between/);
  assert.throws(() => ledger.setCap("", 5), /Unknown client/);
  assert.equal(ledger.budget("codex"), null);
  ledger.setCap("codex", 5);
  const now = new Date("2026-11-30T12:00:00.000Z");
  const relay = (at, input, model = "m") => row({ source: "relay", client: "codex", provider: "openai", endpoint: "/v1/responses", at, input, model });
  ledger.insert([relay("2026-11-29T11:59:00.000Z", 2_000_000), relay("2026-11-29T12:30:00.000Z", 1_000_000),
    relay("2026-11-30T11:00:00.000Z", 500_000), row({ source: "codex", client: "codex", at: "2026-11-30T11:00:00.000Z", input: 9_000_000 })]);
  ledger.setPricer(row => row.model === "free" ? { cost: null, saved: null } : pricer(row));
  ledger.insert([relay("2026-11-30T11:30:00.000Z", 10, "free")]);
  // Only relay rows inside 24 hours count: $1 + $0.50. The imported Codex row is subscription use.
  assert.deepEqual(ledger.budget("codex", now), { cap: 5, spent: 1.5, unpriced: 1 });
  ledger.insert([relay("2026-11-30T11:45:00.000Z", 4_000_000)]);
  const later = new Date(now.getTime() + 1000);
  // An insert clears the cache, so a new row counts at once.
  assert.equal(ledger.budget("codex", later).spent, 5.5);
  assert.deepEqual(ledger.report({ now: later, days: 1, timeZone: "UTC" }).budgets, [{ client: "codex", cap: 5, spent: 5.5, unpriced: 1, stopped: true }]);
  ledger.setCap("codex", 10);
  assert.equal(ledger.budget("codex", later).cap, 10);
  ledger.setCap("codex", null);
  assert.equal(ledger.budget("codex", later), null);
  assert.deepEqual(ledger.report({ now: later, days: 1, timeZone: "UTC" }).budgets, []);
});

test("budget reuses a client's sum within one second", t => {
  const temp = mkdtempSync(join(tmpdir(), "harbor-budget-"));
  const filename = join(temp, "usage.sqlite");
  const ledger = openLedger(filename);
  const other = new DatabaseSync(filename);
  // Close before deleting: Windows cannot remove an open SQLite file, and after hooks run in order.
  t.after(() => { other.close(); ledger.close(); rmSync(temp, { force: true, recursive: true }); });
  ledger.setCap("script", 10);
  const now = new Date("2026-11-30T12:00:00.000Z");
  assert.equal(ledger.budget("script", now).spent, 0);
  // A row written behind the ledger's back shows only once the second rolls over.
  other.prepare(`INSERT INTO calls (source, at, client, endpoint, status, input, cost) VALUES ('relay', ?, 'script', '/v1/responses', 200, 1, 3)`)
    .run(now.toISOString());
  assert.equal(ledger.budget("script", now).spent, 0);
  assert.equal(ledger.budget("script", new Date(now.getTime() + 1000)).spent, 3);
});

test("plans value subscription tools at API prices over 30 days", t => {
  const ledger = priced(t);
  const now = new Date("2026-11-30T12:00:00.000Z");
  ledger.insert([row({ extId: "1", at: "2026-11-29T12:00:00.000Z", input: 3_000_000 }), row({ extId: "2", at: "2026-10-20T12:00:00.000Z" }),
    row({ source: "codex", client: "Codex", provider: "openai", at: "2026-11-15T12:00:00.000Z", input: 2_000_000 }),
    row({ source: "relay", client: "Claude Code", at: "2026-11-29T12:00:00.000Z", input: 7_000_000 })]);
  assert.throws(() => ledger.setPlan("google", 20), /Unknown provider/);
  assert.throws(() => ledger.setPlan("anthropic", -1), /monthly plan/);
  ledger.setPlan("anthropic", 200);
  const { plans } = ledger.report({ now, days: 30, timeZone: "UTC" });
  assert.deepEqual(plans, { anthropic: { monthly: 200, value: 3 }, openai: { monthly: null, value: 2 } });
  ledger.setPlan("anthropic", null);
  assert.equal(ledger.report({ now, days: 30, timeZone: "UTC" }).plans.anthropic.monthly, null);
});

test("the Claude 5 hour block starts at the hour of the first call after a 5 hour gap", t => {
  const ledger = priced(t);
  ledger.insert([
    row({ extId: "1", at: "2026-11-30T01:10:00.000Z" }),
    row({ extId: "2", at: "2026-11-30T03:00:00.000Z" }),
    // 5 hours after 03:00 starts a new block at 08:00.
    row({ extId: "3", at: "2026-11-30T08:20:00.000Z" }),
    row({ extId: "4", at: "2026-11-30T12:59:00.000Z" }),
    // Past the 08:00 to 13:00 block, a call starts the next one even without a gap.
    row({ extId: "5", at: "2026-11-30T13:05:00.000Z", input: 2_000_000 }),
    row({ source: "codex", client: "Codex", at: "2026-11-30T13:30:00.000Z" }),
  ]);
  const limits = now => ledger.report({ now: new Date(now), days: 1, timeZone: "UTC" }).limits.claude;
  assert.deepEqual(limits("2026-11-30T12:59:30.000Z"), { start: "2026-11-30T08:00:00.000Z", end: "2026-11-30T13:00:00.000Z", cost: 2, calls: 2 });
  assert.deepEqual(limits("2026-11-30T14:00:00.000Z"), { start: "2026-11-30T13:00:00.000Z", end: "2026-11-30T18:00:00.000Z", cost: 2, calls: 1 });
  assert.equal(limits("2026-11-30T18:00:00.000Z"), null);
});

test("report ranks models, tools, projects and sessions and forecasts from 56 full days", t => {
  const ledger = priced(t);
  const now = new Date("2026-11-30T12:00:00.000Z");
  ledger.insert([
    row({ extId: "1", model: "opus", project: "a", session: "s1", at: "2026-11-30T09:00:00.000Z", input: 6_000_000 }),
    row({ extId: "2", model: "haiku", project: "a", session: "s1", at: "2026-11-30T09:05:00.000Z", input: 1_000_000 }),
    row({ source: "codex", client: "Codex", provider: "openai", model: "gpt", project: "b", session: "s2", at: "2026-11-30T10:00:00.000Z", input: 2_000_000 }),
    row({ source: "relay", client: "Claude Code", model: "opus", at: "2026-11-30T10:00:00.000Z", input: 1_000_000 }),
  ]);
  let report = ledger.report({ now, days: 7, timeZone: "UTC" });
  assert.deepEqual(report.models.map(model => [model.name, model.cost, model.tools.sort(), model.vital]), [
    ["opus", 7, ["Claude Code"], true], ["gpt", 2, ["Codex"], true], ["haiku", 1, ["Claude Code"], false]]);
  assert.deepEqual(report.tools.map(tool => [tool.id, tool.name, tool.cost]), [["claude-code", "Claude Code", 7], ["codex", "Codex", 2], ["relay:Claude Code", "Claude Code", 1]]);
  assert.deepEqual(report.projects.map(project => [project.name, project.sessions, project.cost]), [["a", 1, 7], ["b", 1, 2]]);
  assert.deepEqual({ ...report.sessions[0] }, { id: "s1", source: "claude-code", tool: "Claude Code", folder: "a", branch: null, model: "opus",
    startedAt: "2026-11-30T09:00:00.000Z", endedAt: "2026-11-30T09:05:00.000Z", input: 7_000_000, cached: 0, output: 0, cost: 7 });
  assert.equal(report.insights.priciestSession.id, "s1");
  assert.equal(report.insights.forecast, null);
  assert.equal(report.firstRun, false);
  // $1 every day from Oct 1: 60 full days before today, so the forecast uses the last 56.
  ledger.insert(Array.from({ length: 60 }, (_, i) => row({ extId: "d" + i, at: new Date(Date.parse("2026-10-01T15:00:00.000Z") + i * 86400000).toISOString() })));
  report = ledger.report({ now, days: 7, timeZone: "UTC" });
  assert.equal(report.insights.historyDays, 56);
  assert.deepEqual(report.insights.forecast, { expected: 7, low: 7, high: 7 });
  assert.equal(report.insights.forecastUnpriced, 0);
  // An unpriced call inside the forecast's 56 days is reported even when the chosen range does not include it.
  ledger.setPricer(entry => entry.model === "mystery" ? { cost: null, saved: null } : pricer(entry));
  ledger.insert([row({ extId: "u1", model: "mystery", at: "2026-11-02T15:00:00.000Z" })]);
  report = ledger.report({ now, days: 7, timeZone: "UTC" });
  assert.equal(report.totals.unpriced, 0);
  assert.equal(report.insights.forecastUnpriced, 1);
  assert.equal(openLedger(":memory:").report().firstRun, true);
});

test("reprice can be limited to the models whose price changed", t => {
  const ledger = priced(t);
  const options = { now: new Date("2026-11-29T13:00:00.000Z"), days: 1, timeZone: "UTC" };
  ledger.insert([row({ extId: "msg_x", model: "claude-x" }), row({ extId: "msg_y", model: "claude-y-20261001" })]);
  assert.equal(ledger.report(options).totals.cost, 2);
  ledger.setPricer(() => ({ cost: 5, saved: 0 }));
  ledger.reprice(["CLAUDE-Y"]);
  assert.equal(ledger.report(options).totals.cost, 6);
  ledger.reprice([]);
  assert.equal(ledger.report(options).totals.cost, 6);
  ledger.reprice();
  assert.equal(ledger.report(options).totals.cost, 10);
});

test("CSV export quotes text and keeps formulas from running in spreadsheets", t => {
  const temp = mkdtempSync(join(tmpdir(), "harbor-csv-"));
  t.after(() => rmSync(temp, { force: true, recursive: true }));
  const ledger = priced(t);
  ledger.insert([row({ extId: "msg_csv", project: "=HYPERLINK(\"x\")", branch: "fix, \"quotes\"", cached: 250_000 })]);
  const file = join(temp, "calls.csv");
  ledger.exportCsv(file);
  const [header, line, end] = readFileSync(file, "utf8").split("\n");
  assert.equal(header, "at,source,client,provider,model,project,branch,session,endpoint,status,milliseconds,input,cached,cache_write,cache_write_1h,output,reasoning,cost,saved");
  assert.equal(line, `2026-11-29T12:00:00.000Z,claude-code,Claude Code,anthropic,claude-x,"'=HYPERLINK(""x"")","fix, ""quotes""",,claude-code,200,,1000000,250000,0,0,0,,1,0.125`);
  assert.equal(end, "");
});

test("a relay row replaces an imported row with the same ext_id so caps, totals and the rollup agree", t => {
  const temp = mkdtempSync(join(tmpdir(), "harbor-relay-"));
  const filename = join(temp, "usage.sqlite");
  const ledger = openLedger(filename);
  const db = new DatabaseSync(filename);
  t.after(() => { db.close(); ledger.close(); rmSync(temp, { force: true, recursive: true }); });
  ledger.setPricer(pricer);
  ledger.setCap("script", 10);
  const now = new Date("2026-11-29T13:00:00.000Z");
  ledger.insert([row({ extId: "msg_1", project: "harbor", branch: "main", session: "log-session", input: 1_000_000 })]);
  assert.equal(ledger.insert([row({ source: "relay", extId: "msg_1", client: "script", endpoint: "/anthropic/v1/messages",
    status: 200, milliseconds: 40, keyHint: "…a1b2", input: 3_000_000 })]), 0);
  assert.deepEqual(ledger.budget("script", now), { cap: 10, spent: 3, unpriced: 0 });
  const report = ledger.report({ now, days: 1, timeZone: "UTC" });
  assert.equal(report.totals.calls, 1);
  assert.equal(report.totals.cost, 3);
  assert.deepEqual(report.projects.map(project => [project.name, project.cost]), [["harbor", 3]]);
  const sums = table => ({ ...db.prepare(`SELECT ${table === "calls" ? "count(*)" : "sum(calls)"} AS calls, sum(input) AS input,
    sum(cost) AS cost FROM ${table}`).get() });
  assert.deepEqual(sums("rollup"), sums("calls"));
  assert.deepEqual(sums("rollup"), { calls: 1, input: 3_000_000, cost: 3 });
  const stored = ledger.recent()[0];
  assert.deepEqual([stored.client, stored.keyHint, stored.milliseconds, stored.cost], ["script", "…a1b2", 40, 3]);
  assert.deepEqual(report.tools.map(tool => [tool.id, tool.calls, tool.cost]), [["relay:script", 1, 3]]);
});

test("a scoped reprice matches model ids that differ only by dots", t => {
  const ledger = priced(t);
  const options = { now: new Date("2026-11-29T13:00:00.000Z"), days: 1, timeZone: "UTC" };
  ledger.insert([row({ extId: "msg_x", model: "claude-sonnet-4.5" }), row({ extId: "msg_y", model: "claude-opus-4-5" })]);
  ledger.setPricer(() => ({ cost: 5, saved: 0 }));
  ledger.reprice(["claude-sonnet-4-5"]);
  assert.equal(ledger.report(options).totals.cost, 6);
});

test("Codex limits report the fullest live window and name it by length", t => {
  const ledger = priced(t);
  const now = new Date("2026-11-29T12:00:00.000Z");
  const reset = hours => (now.getTime() + hours * 3600000) / 1000;
  const limits = value => {
    ledger.commitImport({ limits: { codex: { at: "2026-11-29T11:00:00.000Z", plan: "plus", ...value } } });
    return ledger.report({ now, days: 1, timeZone: "UTC" }).limits.codex;
  };
  // Some plans log the weekly window as primary.
  let codex = limits({ primary: { used_percent: 30, window_minutes: 10080, resets_at: reset(48) }, secondary: null });
  assert.deepEqual([codex.usedPercent, codex.windowMinutes, codex.windows.map(window => window.name)], [30, 10080, ["weekly"]]);
  codex = limits({ primary: { used_percent: 20, window_minutes: 300, resets_at: reset(2) },
    secondary: { used_percent: 95, window_minutes: 10080, resets_at: reset(72) } });
  assert.deepEqual([codex.usedPercent, codex.windowMinutes, codex.resetsAt, codex.windows.map(window => window.name)],
    [95, 10080, new Date(reset(72) * 1000).toISOString(), ["5 hour", "weekly"]]);
  // An expired window drops out, and the live one binds even with a lower percentage.
  codex = limits({ primary: { used_percent: 99, window_minutes: 300, resets_at: reset(-1) },
    secondary: { used_percent: 40, window_minutes: 1440, resets_at: reset(10) } });
  assert.deepEqual([codex.usedPercent, codex.windows.map(window => window.name)], [40, ["24 hour"]]);
  assert.equal(limits({ primary: { used_percent: 99, window_minutes: 300, resets_at: reset(-1) }, secondary: null }), null);
});

test("pruneStates forgets read positions only under the given prefixes that were not seen", t => {
  const ledger = priced(t);
  ledger.commitImport({ states: { "claude:/a.jsonl": { offset: 1 }, "claude:/gone.jsonl": { offset: 2 }, "codex:/gone.jsonl": { offset: 3 } } });
  ledger.pruneStates(["claude:"], ["claude:/a.jsonl"]);
  assert.deepEqual(Object.keys(ledger.getStates()).sort(), ["claude:/a.jsonl", "codex:/gone.jsonl"]);
});
