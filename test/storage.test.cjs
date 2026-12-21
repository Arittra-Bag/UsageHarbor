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

const HOUR = 3600000;
const DAY_MS = 86400000;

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
  // Each model in the range carries its unpriced calls, so the window can name models nobody can price.
  assert.deepEqual(report.models.map(model => [model.name, model.unpriced]).sort(), [["claude-x", 2]]);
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
  const window = { name: "5 hour", usedPercent: 42.5, windowMinutes: 300, resetsAt: "2026-11-29T16:00:00.000Z",
    start: "2026-11-29T11:00:00.000Z", runOutAt: null };
  assert.deepEqual(report.limits.codex, { kind: "actual", at: "2026-11-29T11:00:00.000Z", origin: "log",
    observedAt: "2026-11-29T11:00:00.000Z", seat: null, plan: "plus", ...window, windows: [window],
    end: window.resetsAt, cost: null, calls: null, usedSince: false,
    bySeat: [{ seat: null, windows: [window], origin: "log", observedAt: "2026-11-29T11:00:00.000Z", kind: "actual", usedSince: false }] });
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
  assert.deepEqual(report.calendar.at(-1), { day: "2026-11-02", cost: 0, calls: 0, unpriced: 0 });
  assert.deepEqual(report.calendar.at(-2), { day: "2026-11-01", cost: 4, calls: 4, unpriced: 0 });
  // Oct 31 2026 is a Saturday (row 5), Nov 1 a Sunday (row 6).
  assert.equal(report.rhythm[5][23], 0.2);
  assert.equal(report.rhythm[6][1], 0.4);
  assert.equal(report.insights.longestStreak, 2);
  assert.deepEqual(report.insights.biggestDay, { day: "2026-11-01", cost: 4, calls: 4, unpriced: 0 });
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
  // An app that used the relay keeps its row with no limit, so a first limit can be set.
  assert.deepEqual(ledger.report({ now: later, days: 1, timeZone: "UTC" }).budgets, [{ client: "codex", cap: null, spent: 5.5, unpriced: 1, stopped: false }]);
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

test("plan value covers the same 30 calendar days as the Overview", t => {
  for (const [timeZone, now, start] of [
    ["UTC", "2026-11-30T12:00:00.000Z", "2026-11-01T00:00:00.000Z"],
    // Clocks go back on 1 November, so late in the evening 30 times 24 hours starts after the first midnight.
    ["America/New_York", "2026-11-21T04:30:00.000Z", "2026-10-22T04:00:00.000Z"],
    ["America/New_York", "2026-11-20T17:00:00.000Z", "2026-10-22T04:00:00.000Z"],
    // Clocks go forward on 8 March.
    ["America/New_York", "2026-03-20T16:00:00.000Z", "2026-02-19T05:00:00.000Z"],
    ["Asia/Kolkata", "2026-11-30T12:00:00.000Z", "2026-10-31T18:30:00.000Z"],
    ["Asia/Kathmandu", "2026-11-30T12:00:00.000Z", "2026-10-31T18:15:00.000Z"],
  ]) {
    const ledger = priced(t);
    const at = ms => new Date(Date.parse(start) + ms).toISOString();
    ledger.insert([
      row({ extId: "before", at: at(-1), input: 7_000_000 }),
      row({ extId: "first", at: at(0), input: 100_000 }),
      row({ extId: "after", at: at(1), input: 200_000 }),
      row({ extId: "last", at: now, input: 400_000 }),
    ]);
    const report = days => ledger.report({ now: new Date(now), days, timeZone });
    const overview = report(30);
    const where = `${timeZone} at ${now}`;
    assert.equal(overview.rangeStart, start, where);
    assert.ok(Math.abs(overview.totals.cost - 0.7) < 1e-9, where);
    // The range picked for the Overview never moves plan value.
    for (const days of [1, 7, 30, 90]) {
      const { plans, planAccounts } = report(days);
      assert.equal(plans.anthropic.value, overview.totals.cost, `${where}, ${days} days`);
      assert.equal(planAccounts.length, 1);
      assert.ok(Math.abs(planAccounts[0].value - overview.totals.cost) < 1e-9, `${where}, ${days} days, per account`);
    }
  }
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
  const limits = now => {
    const claude = ledger.report({ now: new Date(now), days: 1, timeZone: "UTC" }).limits.claude;
    return claude && { kind: claude.kind, usedPercent: claude.usedPercent, resetsAt: claude.resetsAt, start: claude.start, end: claude.end, cost: claude.cost, calls: claude.calls };
  };
  assert.deepEqual(limits("2026-11-30T12:59:30.000Z"), { kind: "estimate", usedPercent: null, resetsAt: "2026-11-30T13:00:00.000Z",
    start: "2026-11-30T08:00:00.000Z", end: "2026-11-30T13:00:00.000Z", cost: 2, calls: 2 });
  assert.deepEqual(limits("2026-11-30T14:00:00.000Z"), { kind: "estimate", usedPercent: null, resetsAt: "2026-11-30T18:00:00.000Z",
    start: "2026-11-30T13:00:00.000Z", end: "2026-11-30T18:00:00.000Z", cost: 2, calls: 1 });
  assert.equal(limits("2026-11-30T18:00:00.000Z"), null);
});

test("calls with no price still count as use, and today counts as a day of history", t => {
  const ledger = priced(t);
  ledger.setPricer(entry => entry.model === "mystery" ? { cost: null, saved: null } : pricer(entry));
  const now = new Date("2026-11-30T12:00:00.000Z");
  ledger.insert([row({ extId: "u1", model: "mystery", at: "2026-11-30T09:00:00.000Z" }), row({ extId: "u2", model: "mystery", at: "2026-11-30T09:05:00.000Z" })]);
  let report = ledger.report({ now, days: 7, timeZone: "UTC" });
  assert.deepEqual([report.series.buckets.at(-1).total, report.series.buckets.at(-1).calls], [0, 2]);
  assert.deepEqual(report.calendar.at(-1), { day: "2026-11-30", cost: 0, calls: 2, unpriced: 2 });
  assert.deepEqual(report.models.map(model => [model.name, model.cost, model.unpriced]), [["mystery", 0, 2]]);
  // Calls today are one day of history, not zero, priced or not.
  assert.equal(report.insights.historyDays, 1);
  ledger.insert([row({ extId: "p1", at: "2026-11-28T10:00:00.000Z" })]);
  report = ledger.report({ now, days: 7, timeZone: "UTC" });
  assert.equal(report.insights.historyDays, 3);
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
    startedAt: "2026-11-30T09:00:00.000Z", endedAt: "2026-11-30T09:05:00.000Z", input: 7_000_000, cached: 0, output: 0, cost: 7, unpriced: 0, via: null });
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
  ledger.insert([row({ extId: "msg_csv", project: "=HYPERLINK(\"x\")", branch: "fix, \"quotes\"", cached: 250_000, agent: "subagent", account: "work" })]);
  const file = join(temp, "calls.csv");
  ledger.exportCsv(file);
  const [header, line, end] = readFileSync(file, "utf8").split("\n");
  assert.equal(header, "at,source,client,provider,model,project,branch,session,endpoint,status,milliseconds,input,cached,cache_write,cache_write_1h,output,reasoning,cost,saved,agent,account");
  assert.equal(line, `2026-11-29T12:00:00.000Z,claude-code,Claude Code,anthropic,claude-x,"'=HYPERLINK(""x"")","fix, ""quotes""",,claude-code,200,,1000000,250000,0,0,0,,1,0.125,subagent,work`);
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

test("migrates a 1.0.4 ledger in place, adding agent and account without losing rows", t => {
  const temp = mkdtempSync(join(tmpdir(), "harbor-migrate-104-"));
  const filename = join(temp, "usage.sqlite");
  // The 1.0.4 calls, limits and rollup tables as that version created them.
  const old = new DatabaseSync(filename);
  old.exec(`
    CREATE TABLE calls (id INTEGER PRIMARY KEY, source TEXT NOT NULL, ext_id TEXT, at TEXT NOT NULL, provider TEXT, model TEXT,
      client TEXT, project TEXT, branch TEXT, session TEXT, endpoint TEXT NOT NULL, status INTEGER NOT NULL, milliseconds INTEGER,
      input INTEGER, cached INTEGER, cache_write INTEGER, cache_write_1h INTEGER, output INTEGER, reasoning INTEGER,
      speed TEXT, geo TEXT, key_hint TEXT, known_cost REAL, cost REAL, saved REAL);
    CREATE UNIQUE INDEX calls_ext_id ON calls(ext_id) WHERE ext_id IS NOT NULL;
    CREATE TABLE limits (source TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO calls (source, ext_id, at, model, client, project, session, endpoint, status, input, cached, output, cost)
      VALUES ('claude-code', 'msg_old', '2026-11-29T12:00:00.000Z', 'claude-x', 'Claude Code', 'harbor', 's1', 'claude-code', 200, 1000000, 0, 0, 1),
             ('codex', 'codex:old', '2026-11-29T12:10:00.000Z', 'gpt', 'Codex', 'harbor', 's2', 'codex', 200, 2000000, 0, 0, 2);
    INSERT INTO limits VALUES ('codex', '{"at":"2026-11-29T12:00:00.000Z","plan":"plus","primary":{"used_percent":10,"window_minutes":300,"resets_at":1795968000}}');
  `);
  old.close();
  let ledger = openLedger(filename);
  t.after(() => { ledger.close(); rmSync(temp, { force: true, recursive: true }); });
  // Adding columns rebuilds nothing. Calls on models that had no price before 2.0 still wait for one full reprice.
  assert.equal(ledger.migrated, false);
  assert.equal(ledger.needsReprice(), true);
  ledger.setPricer(pricer);
  assert.equal(ledger.insert([row({ extId: "msg_new", agent: "subagent", account: "work", at: "2026-11-29T12:20:00.000Z" }),
    row({ extId: "msg_odd", agent: "boss", account: 7, at: "2026-11-29T12:30:00.000Z" })]), 2);
  ledger.close();
  ledger = openLedger(filename);
  const db = new DatabaseSync(filename, { readOnly: true });
  assert.deepEqual(db.prepare("SELECT ext_id, agent, account, cost FROM calls ORDER BY id").all().map(value => ({ ...value })), [
    { ext_id: "msg_old", agent: null, account: null, cost: 1 }, { ext_id: "codex:old", agent: null, account: null, cost: 2 },
    { ext_id: "msg_new", agent: "subagent", account: "work", cost: 1 }, { ext_id: "msg_odd", agent: null, account: null, cost: 1 }]);
  assert.deepEqual({ ...db.prepare("SELECT sum(calls) AS calls, sum(cost) AS cost FROM rollup").get() }, { calls: 4, cost: 5 });
  db.close();
  const report = ledger.report({ now: new Date("2026-11-29T13:00:00.000Z"), days: 1, timeZone: "UTC" });
  assert.equal(report.totals.cost, 5);
  assert.equal(report.limits.codex.usedPercent, 10);
});

test("new sources store with their labels and appear in the series", t => {
  const ledger = priced(t);
  const sources = ["gemini", "copilot", "cline", "qwen"];
  assert.equal(ledger.insert(sources.map(source => row({ source, extId: source + ":1", client: null }))), 4);
  const report = ledger.report({ now: new Date("2026-11-29T13:00:00.000Z"), days: 1, timeZone: "UTC" });
  assert.deepEqual(report.tools.map(tool => tool.name).sort(), ["Cline", "Copilot CLI", "Gemini CLI", "Qwen Code"]);
  assert.deepEqual(sources.map(source => report.series.buckets[12].bySource[source]), [1, 1, 1, 1]);
});

test("limit history stores a reading when the percent moves or 10 minutes pass, and prunes after 30 days", t => {
  const temp = mkdtempSync(join(tmpdir(), "harbor-history-"));
  const filename = join(temp, "usage.sqlite");
  const ledger = openLedger(filename);
  const db = new DatabaseSync(filename);
  t.after(() => { db.close(); ledger.close(); rmSync(temp, { force: true, recursive: true }); });
  const t0 = Date.parse("2026-10-01T00:00:00.000Z");
  const at = minutes => new Date(t0 + minutes * 60000).toISOString();
  const codex = (minutes, primary, secondary) => ledger.setLimit("codex", { at: at(minutes), plan: "plus",
    primary: { used_percent: primary, window_minutes: 300, resets_at: null }, secondary: { used_percent: secondary, window_minutes: 10080, resets_at: null } });
  const readings = () => db.prepare("SELECT at, name, used_percent AS p FROM limit_history ORDER BY at, rowid").all().map(r => [r.at, r.name, r.p]);
  codex(0, 10, 50);
  codex(1, 10, 50); // unchanged within 10 minutes: no readings
  codex(2, 11, 50); // the 5 hour window moved
  codex(12, 11, 50); // 10 minutes since each window's last reading
  codex(-5, 99, 99); // older than the last reading
  // An older reading, as a quick read of an old file can find, also leaves the stored limit alone.
  assert.equal(ledger.limitAt("codex"), at(12));
  assert.throws(() => ledger.setLimit("gemini", { at: at(0) }), /Unknown limit source/);
  assert.throws(() => ledger.setLimit("codex", null), /required/);
  assert.deepEqual(readings(), [[at(0), "5 hour", 10], [at(0), "weekly", 50], [at(2), "5 hour", 11], [at(12), "5 hour", 11], [at(12), "weekly", 50]]);
  // A reading 31 days later prunes everything older than 30 days before it.
  codex(20 * 1440, 30, 60);
  codex(31 * 1440, 31, 61);
  assert.deepEqual(readings().map(([when]) => when), [at(20 * 1440), at(20 * 1440), at(31 * 1440), at(31 * 1440)]);
});

test("a limit reading without a time is saved with the time it arrived, so an older reading still cannot replace it", t => {
  const ledger = priced(t);
  const before = Date.now();
  ledger.setLimit("codex", { plan: "plus", primary: { used_percent: 30, window_minutes: 300 }, secondary: null });
  const stored = Date.parse(ledger.limitAt("codex"));
  assert.ok(stored >= before && stored <= Date.now());
  ledger.setLimit("codex", { at: new Date(before - 60000).toISOString(), primary: { used_percent: 90, window_minutes: 300 }, secondary: null });
  assert.equal(Date.parse(ledger.limitAt("codex")), stored);
  assert.equal(ledger.limits(new Date(stored)).codex.usedPercent, 30);
});

test("limit history reports each window's highest reading per local day over 14 days", t => {
  const ledger = priced(t);
  const claude = (at, fiveHour, weekly) => ledger.setLimit("claude", { at, windows: [
    { name: "5 hour", usedPercent: fiveHour, resetsAt: null, windowMinutes: 300 }, { name: "weekly", usedPercent: weekly, resetsAt: null, windowMinutes: 10080 }] });
  claude("2026-11-09T12:00:00.000Z", 5, 1); // before the 14 local days from Nov 10
  claude("2026-11-20T03:00:00.000Z", 40, 10); // Nov 19 in New York
  claude("2026-11-20T06:00:00.000Z", 80, 12);
  claude("2026-11-20T09:00:00.000Z", 20, 12);
  claude("2026-11-21T09:00:00.000Z", 30, 15);
  const history = ledger.report({ now: new Date("2026-11-23T12:00:00.000Z"), days: 1, timeZone: "America/New_York" }).limitHistory;
  assert.deepEqual(history.claude, [
    { at: "2026-11-19T05:00:00.000Z", name: "5 hour", usedPercent: 40 }, { at: "2026-11-19T05:00:00.000Z", name: "weekly", usedPercent: 10 },
    { at: "2026-11-20T05:00:00.000Z", name: "5 hour", usedPercent: 80 }, { at: "2026-11-20T05:00:00.000Z", name: "weekly", usedPercent: 12 },
    { at: "2026-11-21T05:00:00.000Z", name: "5 hour", usedPercent: 30 }, { at: "2026-11-21T05:00:00.000Z", name: "weekly", usedPercent: 15 }]);
  assert.deepEqual([history.codex, history.copilot], [[], []]);
});

test("limits normalize each source's shape with start, run out time and the binding window", t => {
  const ledger = priced(t);
  const now = Date.parse("2026-11-16T00:00:00.000Z");
  const iso = ms => new Date(ms).toISOString();
  ledger.setLimit("claude", { at: iso(now), session: "s1", costUsd: 3, windows: [
    // 50% in the 2 hours since the 5 hour window began: 100% two hours from now, before its reset.
    { name: "5 hour", usedPercent: 50, resetsAt: iso(now + 3 * HOUR), windowMinutes: 300 },
    // 20% in 2 days of a week: 100% after 10 days, past the reset.
    { name: "weekly", usedPercent: 20, resetsAt: Math.floor((now + 5 * DAY_MS) / 1000), windowMinutes: 10080 }] });
  ledger.setLimit("copilot", { at: iso(now), plan: "pro", windows: [{ name: "premium requests", usedPercent: 60, used: 180,
    entitlement: 300, resetsAt: "2026-12-01T00:00:00Z", unlimited: false }] });
  let { limits } = ledger.report({ now: new Date(now), days: 1, timeZone: "UTC" });
  const { bySeat, ...claude } = limits.claude;
  assert.deepEqual(bySeat, [{ seat: null, windows: claude.windows, origin: "statusline", observedAt: iso(now), kind: "actual", usedSince: false }]);
  assert.deepEqual(claude, { kind: "actual", at: iso(now), origin: "statusline", observedAt: iso(now), seat: null, usedSince: false,
    plan: null, name: "5 hour", usedPercent: 50, windowMinutes: 300,
    resetsAt: iso(now + 3 * HOUR), runOutAt: iso(now + 2 * HOUR), start: iso(now - 2 * HOUR), end: iso(now + 3 * HOUR), cost: null, calls: null,
    windows: [
      { name: "5 hour", usedPercent: 50, windowMinutes: 300, resetsAt: iso(now + 3 * HOUR), start: iso(now - 2 * HOUR), runOutAt: iso(now + 2 * HOUR) },
      { name: "weekly", usedPercent: 20, windowMinutes: 10080, resetsAt: iso(now + 5 * DAY_MS), start: iso(now - 2 * DAY_MS), runOutAt: null }] });
  // Copilot's month runs from Nov 1: 60% in 15 days runs out after 25, on Nov 26.
  assert.deepEqual([limits.copilot.kind, limits.copilot.plan, limits.copilot.name, limits.copilot.start, limits.copilot.windowMinutes, limits.copilot.runOutAt],
    ["actual", "pro", "premium requests", "2026-11-01T00:00:00.000Z", 30 * 1440, "2026-11-26T00:00:00.000Z"]);
  // The window shows Copilot's request counts and an unlimited plan, so they survive normalizing.
  const { used, entitlement, unlimited } = limits.copilot.windows[0];
  assert.deepEqual([used, entitlement, unlimited], [180, 300, false]);
  ledger.setLimit("copilot", { at: iso(now), windows: [{ name: "premium requests", usedPercent: null, resetsAt: "2026-12-01T00:00:00Z", unlimited: true }] });
  assert.equal(ledger.report({ now: new Date(now), days: 1, timeZone: "UTC" }).limits.copilot.windows[0].unlimited, true);
  // At 40% the same pace reaches 100% after the reset.
  ledger.setLimit("copilot", { at: iso(now), windows: [{ name: "premium requests", usedPercent: 40, resetsAt: "2026-12-01T00:00:00Z" }] });
  assert.equal(ledger.report({ now: new Date(now), days: 1, timeZone: "UTC" }).limits.copilot.runOutAt, null);
  // After the 5 hour reset only the weekly window is live and binds.
  limits = ledger.report({ now: new Date(now + 4 * HOUR), days: 1, timeZone: "UTC" }).limits;
  assert.deepEqual([limits.claude.name, limits.claude.usedPercent, limits.claude.windows.length], ["weekly", 20, 1]);
  // A reading older than its window is stale even without a reset time.
  ledger.setLimit("codex", { at: iso(now - 6 * HOUR), primary: { used_percent: 70, window_minutes: 300 }, secondary: null });
  assert.equal(ledger.report({ now: new Date(now), days: 1, timeZone: "UTC" }).limits.codex, null);
  assert.equal(ledger.report({ now: new Date(now - 2 * HOUR), days: 1, timeZone: "UTC" }).limits.codex.usedPercent, 70);
  // Every window expired: Copilot has no limit.
  assert.equal(ledger.report({ now: new Date("2026-12-01T00:00:00.000Z"), days: 1, timeZone: "UTC" }).limits.copilot, null);
});

test("Claude limits are actual with live statusline windows and the 5 hour estimate otherwise", t => {
  const ledger = priced(t);
  const now = new Date("2026-11-30T10:00:00.000Z");
  ledger.insert([row({ extId: "1", at: "2026-11-30T08:20:00.000Z" })]);
  const claude = when => ledger.report({ now: new Date(when), days: 1, timeZone: "UTC" }).limits.claude;
  assert.equal(claude(now).kind, "estimate");
  assert.equal(ledger.report({ now, days: 1, timeZone: "UTC" }).windowUse.claude.cost, 1);
  ledger.setLimit("claude", { at: now.toISOString(), windows: [{ name: "5 hour", usedPercent: 12, resetsAt: "2026-11-30T11:00:00.000Z", windowMinutes: 300 }] });
  assert.deepEqual([claude(now).kind, claude(now).usedPercent], ["actual", 12]);
  // Once the statusline window resets, the estimate returns until Claude Code sends a new one.
  assert.deepEqual([claude("2026-11-30T11:30:00.000Z").kind, claude("2026-11-30T11:30:00.000Z").end], ["estimate", "2026-11-30T13:00:00.000Z"]);
});

test("window use splits the binding window's calls and lists costly cache misses", t => {
  const ledger = priced(t);
  const now = new Date("2026-11-30T12:00:00.000Z");
  ledger.setLimit("claude", { at: now.toISOString(), windows: [{ name: "5 hour", usedPercent: 40, resetsAt: "2026-11-30T15:00:00.000Z", windowMinutes: 300 }] });
  ledger.insert([
    row({ extId: "a", at: "2026-11-30T10:30:00.000Z", session: "s1", project: "a", model: "opus", agent: "main", input: 2_000_000, cached: 0 }),
    row({ extId: "b", at: "2026-11-30T11:00:00.000Z", session: "s1", project: "a", model: "haiku", agent: "subagent", input: 1_000_000, cached: 800_000 }),
    row({ extId: "c", at: "2026-11-30T11:30:00.000Z", session: "s2", project: "b", model: "haiku", input: 1_000_000, cached: 400_000 }),
    // Before the window, from Codex, and through the relay: none count.
    row({ extId: "d", at: "2026-11-30T09:59:00.000Z", session: "s1", project: "a", input: 9_000_000 }),
    row({ source: "codex", client: "Codex", at: "2026-11-30T11:00:00.000Z", session: "x", input: 5_000_000 }),
    row({ source: "relay", client: "Claude Code", at: "2026-11-30T11:00:00.000Z", input: 5_000_000 }),
  ]);
  const { windowUse } = ledger.report({ now, days: 1, timeZone: "UTC" });
  assert.equal(windowUse.codex, null);
  const use = windowUse.claude;
  assert.deepEqual([use.name, use.start, use.end, use.cost, use.calls], ["5 hour", "2026-11-30T10:00:00.000Z", "2026-11-30T15:00:00.000Z", 4, 3]);
  assert.deepEqual(use.bySession, [{ session: "s1", folder: "a", via: null, cost: 3, calls: 2, unpriced: 0 }, { session: "s2", folder: "b", via: null, cost: 1, calls: 1, unpriced: 0 }]);
  assert.deepEqual(use.byProject, [{ name: "a", cost: 3, unpriced: 0 }, { name: "b", cost: 1, unpriced: 0 }]);
  assert.deepEqual(use.byModel, [{ name: "haiku", cost: 2, unpriced: 0 }, { name: "opus", cost: 2, unpriced: 0 }]);
  ledger.setPricer(given => given.model === "unpriced-model" ? null : { cost: given.input / 1e6, saved: null });
  ledger.insert([row({ extId: "u1", at: "2026-11-30T11:45:00.000Z", session: "s3", project: "c", model: "unpriced-model", input: 1000 })]);
  const withUnpriced = ledger.report({ now, days: 1, timeZone: "UTC" }).windowUse.claude;
  assert.deepEqual(withUnpriced.byModel.find(m => m.name === "unpriced-model"), { name: "unpriced-model", cost: 0, unpriced: 1 });
  assert.deepEqual(withUnpriced.byProject.find(p => p.name === "c"), { name: "c", cost: 0, unpriced: 1 });
  // Codex and older rows carry no agent, which counts as the main agent.
  assert.deepEqual(use.byAgent, { main: 3, subagent: 1 });
  assert.deepEqual(use.cacheMisses, [
    { at: "2026-11-30T10:30:00.000Z", session: "s1", folder: "a", model: "opus", input: 2_000_000, cachedShare: 0, cost: 2 },
    { at: "2026-11-30T11:30:00.000Z", session: "s2", folder: "b", model: "haiku", input: 1_000_000, cachedShare: 0.4, cost: 1 }]);
  // A weekly window reads at most 7 days back.
  ledger.setLimit("codex", { at: now.toISOString(), primary: { used_percent: 5, window_minutes: 20160, resets_at: Date.parse("2026-12-05T00:00:00.000Z") / 1000 } });
  const codex = ledger.report({ now, days: 1, timeZone: "UTC" }).windowUse.codex;
  assert.deepEqual([codex.start, codex.cost, codex.calls, codex.byAgent], ["2026-11-21T00:00:00.000Z", 5, 1, { main: 5, subagent: 0 }]);
});

test("a second account stays out of the default account's Claude window and limits() matches the report", t => {
  const ledger = priced(t);
  const now = new Date("2026-11-29T13:00:00.000Z");
  ledger.insert([
    row({ extId: "msg_main", at: "2026-11-29T12:10:00.000Z", session: "main-session" }),
    row({ extId: "msg_work", at: "2026-11-29T12:20:00.000Z", session: "work-session", account: "Work" }),
  ]);
  const report = ledger.report({ now, days: 1, timeZone: "UTC" });
  assert.equal(report.limits.claude.kind, "estimate");
  assert.equal(report.limits.claude.calls, 1);
  assert.equal(report.windowUse.claude.calls, 1);
  assert.deepEqual(report.windowUse.claude.bySession.map(entry => entry.session), ["main-session"]);
  assert.deepEqual(JSON.parse(JSON.stringify(ledger.limits(now))), JSON.parse(JSON.stringify(report.limits)));
});

test("the Claude app's window falls back to the activity block and an old reading with calls since is a floor", t => {
  const ledger = priced(t);
  const windows = [{ name: "5 hour", usedPercent: 3, resetsAt: null, windowMinutes: 300 }, { name: "weekly", usedPercent: 64, resetsAt: null, windowMinutes: 10080 }];
  ledger.insert([row({ extId: "early", at: "2026-11-30T11:55:00.000Z", session: "s1" })]);
  ledger.setLimit("claude", { at: "2026-11-30T12:06:00.000Z", origin: "claude-app", windows });
  const report = when => ledger.report({ now: new Date(when), days: 1, timeZone: "UTC" });
  // The app's numbers carry no reset time, so the window is the 5 hour block that started with the first call.
  const use = report("2026-11-30T12:16:00.000Z").windowUse.claude;
  assert.deepEqual([use.name, use.start, use.end, use.estimated, use.cost], ["5 hour", "2026-11-30T11:00:00.000Z", "2026-11-30T16:00:00.000Z", true, 1]);
  assert.equal(report("2026-11-30T12:16:00.000Z").limits.claude.origin, "claude-app");
  ledger.insert([row({ extId: "after", at: "2026-11-30T12:10:00.000Z", session: "s1" })]);
  // Ten minutes old is still current. Past 15 minutes with a call after it, the reading is a floor.
  assert.equal(report("2026-11-30T12:16:00.000Z").limits.claude.usedSince, false);
  const later = report("2026-11-30T12:30:00.000Z").limits.claude;
  assert.deepEqual([later.usedSince, later.bySeat.map(seat => seat.usedSince)], [true, [true]]);
  // A reading with reset times keeps its own window, not the estimate.
  ledger.setLimit("claude", { at: "2026-11-30T12:29:00.000Z", origin: "statusline", windows: [{ name: "5 hour", usedPercent: 30, resetsAt: "2026-11-30T16:50:00.000Z", windowMinutes: 300 }] });
  const live = report("2026-11-30T12:30:00.000Z");
  assert.deepEqual([live.limits.claude.usedSince, live.windowUse.claude.start, live.windowUse.claude.estimated], [false, "2026-11-30T11:50:00.000Z", false]);
});

test("calls from another folder never mark the default account's reading as behind", t => {
  const ledger = priced(t);
  const seat = ledger.upsertSeat({ seat: "org-work", source: "claude", account: "Work", label: "Work" });
  const weekly = percent => [{ name: "weekly", usedPercent: percent, resetsAt: null, windowMinutes: 10080 }];
  ledger.setLimit("claude", { at: "2026-11-30T12:00:00.000Z", origin: "claude-app", windows: weekly(64) });
  ledger.setLimit("claude", { at: "2026-11-30T12:00:00.000Z", origin: "claude-cache", seat: "org-work", isDefault: false, windows: weekly(65) });
  ledger.insert([row({ extId: "work", at: "2026-11-30T12:20:00.000Z", account: "Work" })]);
  const { bySeat } = ledger.report({ now: new Date("2026-11-30T13:00:00.000Z"), days: 1, timeZone: "UTC" }).limits.claude;
  assert.deepEqual(bySeat.map(entry => [entry.seat === seat ? "work" : "default", entry.usedSince]).sort(), [["default", false], ["work", true]]);
});

test("a server's line counts calls and cost as the report does for the same range", t => {
  const ledger = priced(t);
  const now = new Date("2026-12-01T12:00:00.000Z");
  ledger.insert([row({ extId: "s1", source: "codex", account: "box", at: "2026-12-01T10:00:00.000Z" }),
    row({ extId: "s2", source: "codex", account: "box", at: "2026-12-01T10:05:00.000Z" }),
    // Droid session totals carry cost but are not calls, and a row dated after now is outside the range.
    row({ extId: "d1", source: "droid", account: "box", granularity: "session", at: "2026-12-01T10:10:00.000Z" }),
    row({ extId: "d2", source: "droid", account: "box", granularity: "session", at: "2026-12-01T10:15:00.000Z" }),
    row({ extId: "f1", source: "codex", account: "box", at: "2026-12-05T10:00:00.000Z" }),
    // The report keeps a call dated later in now's quarter hour, as its rollup slot starts at or before now.
    row({ extId: "q1", source: "codex", account: "box", at: "2026-12-01T12:10:00.000Z" }),
    row({ extId: "q2", source: "codex", account: "box", at: "2026-12-01T12:15:00.000Z" })]);
  const report = ledger.report({ now, days: 7, timeZone: "UTC" });
  const [box] = ledger.accountTotals(report.rangeStart, now.toISOString());
  assert.deepEqual([box.calls, box.cost], [report.totals.calls, report.totals.cost]);
  assert.deepEqual([box.calls, box.cost], [3, 5]);
});
