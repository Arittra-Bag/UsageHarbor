"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { openLedger } = require("../desktop/ledger.cjs");
const { alertsToSend } = require("../desktop/alerts.cjs");

const HOUR = 3600000;
const hash = id => createHash("sha256").update(id).digest("hex").slice(0, 16);
const pricer = row => ({ cost: row.input === null ? row.knownCost : (row.input + (row.output ?? 0)) / 1e6, saved: null });
const row = fields => ({ source: "claude-code", extId: null, at: "2026-11-30T12:00:00.000Z", provider: "anthropic", model: "claude-x",
  client: "Claude Code", endpoint: "claude-code", status: 200, input: 1_000_000, cached: 0, output: 0, ...fields });

// Windows cannot delete an open database, and after hooks run in the order they were added, so one hook closes every
// database of the test before it removes any folder.
function cleanup(t) {
  if (!t.harbor) {
    t.harbor = { close: [], remove: [] };
    t.after(() => {
      for (const close of t.harbor.close) close();
      for (const folder of t.harbor.remove) rmSync(folder, { recursive: true, force: true });
    });
  }
  return t.harbor;
}

function temp(t) {
  const folder = mkdtempSync(join(tmpdir(), "usage-harbor-v2-"));
  cleanup(t).remove.push(folder);
  return folder;
}

function open(t, file = join(temp(t), "ledger.sqlite")) {
  const ledger = openLedger(file);
  ledger.setPricer(pricer);
  const db = new DatabaseSync(file);
  cleanup(t).close.push(() => { db.close(); ledger.close(); });
  return { ledger, db };
}

test("calls store via and granularity as given and the seat only as a hash", t => {
  const { ledger, db } = open(t);
  ledger.insert([row({ extId: "a", via: "vscode", seat: "org_raw_123", granularity: "session" }), row({ extId: "b" }),
    row({ extId: "c", via: 7, seat: "", granularity: "x".repeat(33) })]);
  assert.deepEqual(db.prepare("SELECT via, seat, granularity FROM calls ORDER BY id").all().map(value => ({ ...value })), [
    { via: "vscode", seat: hash("org_raw_123"), granularity: "session" },
    { via: null, seat: null, granularity: null }, { via: null, seat: null, granularity: null }]);
  assert.match(hash("org_raw_123"), /^[0-9a-f]{16}$/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM calls WHERE seat LIKE '%org_raw%'").get().n, 0);
});

test("seats are stored under the hash, keep fields left out and clear fields set to null", t => {
  const { ledger, db } = open(t);
  assert.throws(() => ledger.upsertSeat({ source: "claude" }), /seat id/);
  const seat = ledger.upsertSeat({ seat: "org_raw_123", source: "claude", account: "work", orgName: "Acme", orgType: "team",
    seatTier: "max", role: "member", email: "owner@example.com" });
  assert.equal(seat, hash("org_raw_123"));
  assert.equal(ledger.upsertSeat({ seat: "org_raw_123", label: "Work", email: null }), seat);
  const { updatedAt, ...stored } = ledger.seats()[0];
  assert.deepEqual({ ...stored }, { seat, source: "claude", account: "work", label: "Work", orgName: "Acme", orgType: "team",
    seatTier: "max", role: "member", email: null });
  assert.ok(Date.parse(updatedAt) > 0);
  assert.equal(ledger.seats().length, 1);
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM seats").all()).includes("org_raw_123"));
});

test("limit readings carry their origin, the time they were seen and the hashed seat", t => {
  const { ledger, db } = open(t);
  const now = Date.parse("2026-11-30T12:00:00.000Z");
  const iso = ms => new Date(ms).toISOString();
  const windows = [{ name: "5 hour", usedPercent: 40, resetsAt: iso(now + HOUR), windowMinutes: 300 }];
  // Callers that send none of the new fields get the default for their path.
  ledger.setLimit("claude", { at: iso(now), windows });
  ledger.commitImport({ limits: { codex: { at: iso(now), primary: { used_percent: 10, window_minutes: 300, resets_at: (now + HOUR) / 1000 } } } });
  let limits = ledger.limits(new Date(now));
  assert.deepEqual([limits.claude.origin, limits.claude.observedAt, limits.claude.seat], ["statusline", iso(now), null]);
  assert.deepEqual([limits.codex.origin, limits.codex.observedAt, limits.codex.seat], ["log", iso(now), null]);
  ledger.setLimit("claude", { at: iso(now + 60000), origin: "claude-cache", observedAt: iso(now + 90000), seat: "org_raw_123",
    windows: [{ ...windows[0], usedPercent: 45 }] });
  ledger.setLimit("codex", { at: iso(now + 60000), origin: "nonsense", primary: { used_percent: 20, window_minutes: 300 } });
  limits = ledger.report({ now: new Date(now + 2 * 60000), days: 1, timeZone: "UTC" }).limits;
  assert.deepEqual([limits.claude.origin, limits.claude.observedAt, limits.claude.seat], ["claude-cache", iso(now + 90000), hash("org_raw_123")]);
  assert.equal(limits.codex.origin, "statusline");
  assert.deepEqual({ ...db.prepare("SELECT origin, observed_at, seat FROM limit_history WHERE source = 'claude' ORDER BY at DESC").get() },
    { origin: "claude-cache", observed_at: iso(now + 90000), seat: hash("org_raw_123") });
  assert.ok(!db.prepare("SELECT value FROM limits WHERE source = 'claude'").get().value.includes("org_raw_123"));
  // A reading stored by 1.x has no origin and reads as the only writer that source had. It knew no seats.
  db.exec("DELETE FROM seat_limits");
  db.prepare("UPDATE limits SET value = ? WHERE source = 'claude'").run(JSON.stringify({ at: iso(now), windows }));
  assert.equal(ledger.limits(new Date(now)).claude.origin, "statusline");
});

test("an added Codex folder's readings are stored per seat and never make the default seat another account's", t => {
  const { ledger, db } = open(t);
  const now = Date.parse("2026-11-30T12:00:00.000Z");
  const at = new Date(now).toISOString();
  const reading = (used, extra) => ({ at, primary: { used_percent: used, window_minutes: 300, resets_at: (now + HOUR) / 1000 }, ...extra });
  // The Codex check stores the default folder's account under its seat.
  ledger.setLimit("codex", { at, origin: "codex-check", seat: "acct-home", windows: [{ name: "5 hour", usedPercent: 70, resetsAt: new Date(now + HOUR).toISOString(), windowMinutes: 300 }] });
  // One import batch: the default folder's seatless reading, an added folder on another account and one on the default account.
  ledger.commitImport({ limits: { codex: [reading(70), reading(30, { seat: hash("acct-work"), isDefault: false, account: "Work" }),
    reading(72, { at: new Date(now + 60000).toISOString(), seat: hash("acct-home"), isDefault: false, account: "Home copy" })] } });
  const stored = Object.fromEntries(db.prepare("SELECT seat, is_default FROM seat_limits WHERE source = 'codex'").all().map(row => [row.seat, row.is_default]));
  assert.deepEqual(stored, { [hash("acct-home")]: 1, [hash("acct-work")]: 0 });
  // The newer reading on the default seat stands for the default account, so it is not shown as a second account.
  const { codex } = ledger.limits(new Date(now + 120000));
  assert.deepEqual([codex.seat, codex.usedPercent], [hash("acct-home"), 72]);
  assert.deepEqual(codex.bySeat.map(r => [r.seat, r.windows[0].usedPercent]).sort(), [[hash("acct-home"), 72], [hash("acct-work"), 30]].sort());
});

test("a Codex check of another account leaves the account it read before to its added folder", t => {
  const { ledger } = open(t);
  const now = Date.parse("2026-11-30T12:00:00.000Z");
  const iso = ms => new Date(ms).toISOString();
  const check = (seat, ms) => ledger.setLimit("codex", { origin: "codex-check", observedAt: iso(ms), seat,
    windows: [{ name: "5 hour", usedPercent: 20, resetsAt: iso(now + HOUR), windowMinutes: 300 }] });
  check("acct-x", now - 60 * 60000);
  check("acct-y", now - 30 * 60000);
  ledger.commitImport({ limits: { codex: [{ at: iso(now - 5 * 60000), primary: { used_percent: 90, window_minutes: 300, resets_at: (now + HOUR) / 1000 },
    seat: hash("acct-x"), isDefault: false, account: "work" }] } });
  const { codex } = ledger.limits(new Date(now));
  assert.equal(codex.seat, hash("acct-y"));
  assert.deepEqual(codex.bySeat.map(r => [r.seat, r.windows[0].usedPercent]).sort(), [[hash("acct-x"), 90], [hash("acct-y"), 20]].sort());
});

test("a Codex log reading on the check's seat keeps the banked resets, and two folders on one account alert once", t => {
  const { ledger } = open(t);
  const now = Date.parse("2026-11-30T12:00:00.000Z");
  const iso = ms => new Date(ms).toISOString();
  const resetCredits = { count: 2, credits: [{ type: "codexRateLimits", expiresAt: null }] };
  ledger.setLimit("codex", { origin: "codex-check", observedAt: iso(now - 10 * 60000), seat: "acct-x", resetCredits,
    windows: [{ name: "5 hour", usedPercent: 70, resetsAt: iso(now + HOUR), windowMinutes: 300 }] });
  const log = (used, ms, extra) => ({ at: iso(ms), primary: { used_percent: used, window_minutes: 300, resets_at: (now + HOUR) / 1000 }, seat: hash("acct-x"), ...extra });
  // The default folder and an added folder signed in to the same account.
  ledger.commitImport({ limits: { codex: [log(85, now - 6 * 60000), log(86, now - 5 * 60000, { isDefault: false, account: "copy" })] } });
  assert.deepEqual(ledger.resetCredits("codex"), { ...resetCredits, observedAt: iso(now - 10 * 60000) });
  const sent = alertsToSend(ledger.limits(new Date(now)), [80, 95], {}, [["codex", "Codex"]]).send;
  assert.deepEqual(sent.map(alert => [alert.seat, alert.window.usedPercent]), [[hash("acct-x"), 86]]);
});

test("session total rows count toward cost but not toward calls", t => {
  const { ledger, db } = open(t);
  const now = Date.parse("2026-11-30T12:30:00.000Z");
  ledger.setLimit("claude", { at: new Date(now).toISOString(), windows: [{ name: "5 hour", usedPercent: 50,
    resetsAt: new Date(now + 3 * HOUR).toISOString(), windowMinutes: 300 }] });
  ledger.insert([row({ extId: "call", session: "s1", input: 1_000_000 }),
    row({ extId: "total-1", session: "s2", input: 4_000_000, granularity: "session" }),
    row({ extId: "total-2", input: 2_000_000, granularity: "session" }),
    row({ extId: "total-3", input: 3_000_000, granularity: "session" })]);
  const read = () => ledger.report({ now: new Date(now), days: 1, timeZone: "UTC" });
  let report = read();
  assert.deepEqual([report.totals.cost, report.totals.calls], [10, 1]);
  assert.deepEqual(report.tools.map(tool => [tool.id, tool.cost, tool.calls]), [["claude-code", 10, 1]]);
  const use = report.windowUse.claude;
  assert.deepEqual([use.cost, use.calls], [10, 1]);
  assert.deepEqual(use.bySession.map(session => [session.session, session.cost, session.calls]), [["s2", 4, 0], ["s1", 1, 1]]);
  assert.deepEqual(use.cacheMisses.map(miss => miss.cost), [1]);
  // One of two session totals under the same key gains a project. The other keeps its cost in the sums.
  ledger.insert([row({ extId: "total-2", project: "/work/a", input: 2_000_000, granularity: "session" })]);
  report = read();
  assert.deepEqual([report.totals.cost, report.totals.calls], [10, 1]);
  assert.deepEqual(report.projects.map(project => [project.name, project.cost]), [["/work/a", 2]]);
  // A rebuild from the stored calls agrees with the running sums.
  const sums = () => ({ ...db.prepare("SELECT sum(calls) AS calls, sum(cost) AS cost, count(*) AS keys FROM rollup").get() });
  const running = sums();
  ledger.setPricer(row => ({ cost: pricer(row).cost * 2, saved: null }));
  ledger.reprice();
  assert.deepEqual(sums(), { ...running, cost: 20 });
});

test("a ledger written by the released version opens with its data intact and the 2.0 columns added", t => {
  let released;
  try {
    released = execFileSync("git", ["show", "v1.0.5:desktop/ledger.cjs"], { cwd: join(__dirname, ".."), stdio: ["ignore", "pipe", "ignore"] });
  } catch (error) {
    // 2.0 upgrades from the last 1.x release, read from its tag. CI fetches the tag, so only a clone without tags skips.
    if (process.env.CI) throw error;
    return t.skip("the v1.0.5 tag is not available");
  }
  const folder = temp(t);
  writeFileSync(join(folder, "ledger-main.cjs"), released);
  const file = join(folder, "ledger.sqlite");
  const old = require(join(folder, "ledger-main.cjs")).openLedger(file);
  old.setPricer(pricer);
  const limit = { at: "2026-11-30T12:00:00.000Z", plan: "plus", primary: { used_percent: 30, window_minutes: 300, resets_at: 1796054400 } };
  assert.equal(old.commitImport({ rows: [row({ extId: "a", session: "s1", project: "/work/a" }), row({ extId: "b", input: 2_000_000, account: "work" }),
    row({ source: "codex", client: "Codex", extId: "c", input: 3_000_000 })], states: { "codex:/a.jsonl": { offset: 9 } }, limits: { codex: limit } }), 3);
  const now = new Date("2026-11-30T13:00:00.000Z");
  const before = old.report({ now, days: 7, timeZone: "UTC" });
  old.close();

  const { ledger, db } = open(t, file);
  const names = table => db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name);
  for (const column of ["via", "seat", "granularity"]) assert.ok(names("calls").includes(column), column);
  for (const column of ["origin", "observed_at", "seat"]) assert.ok(names("limit_history").includes(column), column);
  assert.deepEqual(names("seats"), ["seat", "source", "account", "label", "org_name", "org_type", "seat_tier", "role", "email", "updated_at"]);
  assert.deepEqual(db.prepare("SELECT ext_id, input, cost, project, account, via, seat, granularity FROM calls ORDER BY id").all().map(value => ({ ...value })), [
    { ext_id: "a", input: 1_000_000, cost: 1, project: "/work/a", account: null, via: null, seat: null, granularity: null },
    { ext_id: "b", input: 2_000_000, cost: 2, project: null, account: "work", via: null, seat: null, granularity: null },
    { ext_id: "c", input: 3_000_000, cost: 3, project: null, account: null, via: null, seat: null, granularity: null }]);
  assert.deepEqual(ledger.getStates(), { "codex:/a.jsonl": { offset: 9 } });
  const after = ledger.report({ now, days: 7, timeZone: "UTC" });
  assert.deepEqual(after.totals, before.totals);
  // 2.0 sessions name the app that started them, unknown for calls stored before.
  // 2.1.1 sessions count their calls with no price.
  assert.deepEqual(after.sessions, before.sessions.map(session => ({ ...session, via: null, unpriced: 0 })));
  const { origin, observedAt, seat, bySeat, usedSince, ...codex } = after.limits.codex;
  assert.deepEqual(codex, before.limits.codex);
  assert.deepEqual([origin, observedAt, seat, usedSince], ["log", limit.at, null, false]);
  assert.deepEqual(after.limitHistory, before.limitHistory);
  // The upgraded ledger takes rows with the new fields next to the old ones.
  assert.equal(ledger.insert([row({ extId: "d", via: "cli", seat: "org_raw_123", granularity: "session" })]), 1);
  assert.equal(ledger.report({ now, days: 7, timeZone: "UTC" }).totals.cost, 7);
});

test("an import batch can drop stored calls of its own source, with their place in the rollup", t => {
  const { ledger, db } = open(t);
  ledger.insert([row({ extId: "keep" }), row({ extId: "copy" }), row({ extId: "other" })]);
  const before = { ...db.prepare("SELECT sum(calls) AS calls, sum(input) AS input FROM rollup").get() };
  const source = db.prepare("SELECT source FROM calls WHERE ext_id = 'copy'").get().source;
  ledger.commitImport({ rows: [], drop: [{ source, extId: "copy" }, { source: "not-" + source, extId: "other" }, { source, extId: "missing" }, null] });
  assert.deepEqual(db.prepare("SELECT ext_id FROM calls ORDER BY ext_id").all().map(value => value.ext_id), ["keep", "other"]);
  const after = { ...db.prepare("SELECT sum(calls) AS calls, sum(input) AS input FROM rollup").get() };
  assert.deepEqual(after, { calls: before.calls - 1, input: before.input * 2 / 3 });
});
