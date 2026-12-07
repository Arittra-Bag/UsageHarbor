"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const vm = require("node:vm");
const { DatabaseSync } = require("node:sqlite");
const { openLedger } = require("../desktop/ledger.cjs");
const { cacheWaste } = require("../desktop/planner.cjs");
const schedule = require("../desktop/codex-check-schedule.cjs");

const hash = id => createHash("sha256").update(id).digest("hex").slice(0, 16);
const HOUR = 3600000;

function fresh(t) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-review-133-g1-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  ledger.setPricer(() => ({ cost: 1, saved: 0 }));
  return ledger;
}
const call = (source, extId, at, extra = {}) => ({ source, extId, at: new Date(at).toISOString(), provider: "fixture", model: "fixture",
  client: "fixture", endpoint: source, status: 200, input: 100, cached: 0, output: 10, ...extra });
const fiveHour = (now, usedPercent) => [{ name: "5 hour", usedPercent, windowMinutes: 300, resetsAt: new Date(now + HOUR).toISOString() }];
const weekly = (now, usedPercent) => [{ name: "weekly", usedPercent, windowMinutes: 10080, resetsAt: new Date(now + 24 * HOUR).toISOString() }];

test("a folder whose account changed keeps its unseated spend under the folder label", t => {
  const ledger = fresh(t);
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  const first = ledger.upsertSeat({ seat: "org-first", source: "claude", account: "work", label: "work" });
  const second = ledger.upsertSeat({ seat: "org-second", source: "claude", account: "work", label: "work" });
  ledger.insert([call("claude-code", "a", now - HOUR, { seat: "org-first", account: "work" }),
    call("claude-code", "b", now - HOUR, { seat: "org-second", account: "work" }),
    call("claude-code", "c", now - HOUR, { account: "work" })]);
  const accounts = ledger.report({ now: new Date(now), days: 7, timeZone: "UTC" }).planAccounts;
  assert.deepEqual([first, second, null].map(seat => accounts.find(row => row.seat === seat)?.value), [1, 1, 1]);
});

test("the Copilot window totals cover the whole month", t => {
  const ledger = fresh(t);
  const now = Date.parse("2026-12-11T12:00:00.000Z");
  ledger.setLimit("copilot", { at: new Date(now).toISOString(), windows: [{ name: "premium requests", usedPercent: 25, resetsAt: "2027-01-01T00:00:00.000Z" }] });
  ledger.insert([call("copilot", "early", Date.parse("2026-12-02T12:00:00.000Z")), call("copilot", "late", now - HOUR)]);
  const use = ledger.report({ now: new Date(now), days: 1, timeZone: "UTC" }).windowUse.copilot;
  assert.equal(use.calls, 2);
  assert.equal(use.cost, 2);
});

test("session concentration counts every session, not only the 100 shown", t => {
  const ledger = fresh(t);
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  ledger.insert(Array.from({ length: 200 }, (_, i) => call("claude-code", `s${i}`, now - HOUR, { session: `session-${i}` })));
  const report = ledger.report({ now: new Date(now), days: 7, timeZone: "UTC" });
  assert.equal(report.sessions.length, 100);
  assert.equal(report.insights.pareto.sessions.totalCount, 200);
  assert.equal(report.insights.pareto.sessions.topCount, 160);
});

test("an unseated default folder call after a verified default reading marks it behind", t => {
  const ledger = fresh(t);
  const now = Date.now();
  ledger.setLimit("codex", { at: new Date(now - 2 * HOUR).toISOString(), origin: "codex-check", seat: "fixture-default", windows: fiveHour(now, 30) });
  assert.equal(ledger.limits(new Date(now)).codex.usedSince, false);
  ledger.insert([call("codex", "other-folder", now - HOUR, { account: "first" })]);
  assert.equal(ledger.limits(new Date(now)).codex.usedSince, false);
  ledger.insert([call("codex", "default-folder", now - HOUR)]);
  assert.equal(ledger.limits(new Date(now)).codex.usedSince, true);
});

test("a default check promotes its seat even when that seat has a newer log", t => {
  const ledger = fresh(t);
  const now = Date.now();
  ledger.setLimit("codex", { at: new Date(now - 10 * 60000).toISOString(), origin: "codex-check", seat: "fixture-a", windows: fiveHour(now, 10) });
  ledger.setLimit("codex", { at: new Date(now - 60000).toISOString(), origin: "log", seat: "fixture-b", account: "first", isDefault: false, windows: fiveHour(now, 50) });
  ledger.setLimit("codex", { at: new Date(now - 2 * 60000).toISOString(), origin: "codex-check", seat: "fixture-b", windows: fiveHour(now, 40) });
  const limit = ledger.limits(new Date(now)).codex;
  assert.equal(limit.seat, hash("fixture-b"));
  assert.equal(limit.usedPercent, 50);
});

for (const revoke of ["rebind", "revoke"]) {
  test(`the planner drops every reading of a folder after ${revoke}, and keeps the other folder's`, t => {
    const ledger = fresh(t);
    const now = Date.now();
    const check = (account, minutes, windows) => ledger.setLimit("codex", { at: new Date(now - minutes * 60000).toISOString(), origin: "codex-check",
      seat: "fixture-shared", account, isDefault: false, windows });
    check("first", 30, fiveHour(now, 80));
    check("first", 20, fiveHour(now, 90));
    if (revoke === "rebind") {
      check("second", 10, weekly(now, 20));
      assert.equal(ledger.rebindCodexCheck("fixture-shared", "first", "second"), true);
    } else {
      ledger.revokeCodexCheck("fixture-shared");
      check("second", 10, weekly(now, 20));
    }
    const readings = ledger.plannerRows(new Date(now - HOUR).toISOString(), true).readings.filter(row => row.source === "codex");
    assert.deepEqual(readings.map(row => [row.name, row.usedPercent]), [["weekly", 20]]);
  });
}

test("a folder's rebind keeps another folder's reading that matched it within ten minutes", t => {
  const ledger = fresh(t);
  const now = Date.now();
  const check = (account, minutes, usedPercent) => ledger.setLimit("codex", { at: new Date(now - minutes * 60000).toISOString(), origin: "codex-check",
    seat: "fixture-shared", account, isDefault: false, windows: fiveHour(now, usedPercent) });
  check("first", 30, 80);
  check("second", 25, 80);
  check("first", 20, 90);
  assert.equal(ledger.rebindCodexCheck("fixture-shared", "first", "second"), true);
  const readings = ledger.plannerRows(new Date(now - HOUR).toISOString(), true).readings.filter(row => row.source === "codex");
  assert.deepEqual(readings.map(row => [row.name, row.usedPercent]), [["5 hour", 80]]);
});

test("a folder's rebind keeps another folder's reading taken at the same moment with the same values", t => {
  const ledger = fresh(t);
  const now = Date.now();
  const check = account => ledger.setLimit("codex", { at: new Date(now - 20 * 60000).toISOString(), origin: "codex-check",
    seat: "fixture-shared", account, isDefault: false, windows: fiveHour(now, 80) });
  check("first");
  check("second");
  assert.equal(ledger.rebindCodexCheck("fixture-shared", "first", "second"), true);
  const readings = ledger.plannerRows(new Date(now - HOUR).toISOString(), true).readings.filter(row => row.source === "codex");
  assert.deepEqual(readings.map(row => [row.name, row.usedPercent]), [["5 hour", 80]]);
});

test("a rebind still drops a matching reading stored before 2.3 without a folder", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-review-133-g1-"));
  const file = join(dir, "ledger.sqlite"), now = Date.now();
  let ledger = openLedger(file);
  ledger.setLimit("codex", { at: new Date(now - 20 * 60000).toISOString(), origin: "codex-check", seat: "fixture-shared",
    account: "first", isDefault: false, windows: fiveHour(now, 80) });
  ledger.close();
  const db = new DatabaseSync(file);
  db.exec("UPDATE limit_history SET account = NULL");
  db.close();
  ledger = openLedger(file);
  // Windows cannot remove an open database, so the ledger closes before its folder goes.
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  ledger.setLimit("codex", { at: new Date(now - 10 * 60000).toISOString(), origin: "codex-check", seat: "fixture-shared",
    account: "second", isDefault: false, windows: weekly(now, 20) });
  assert.equal(ledger.rebindCodexCheck("fixture-shared", "first", "second"), true);
  const readings = ledger.plannerRows(new Date(now - HOUR).toISOString(), true).readings.filter(row => row.source === "codex");
  assert.deepEqual(readings.map(row => [row.name, row.usedPercent]), [["weekly", 20]]);
});

test("cache waste stays finite for a price without an output rate", () => {
  const now = Date.parse("2026-12-02T12:00:00.000Z");
  const prices = { "claude-sonnet-5": { provider: "anthropic", input: 3, cacheRead: 0.3 } };
  const calls = [0, 10, 20, 30].map(minutes => ({ source: "claude-code", model: "claude-sonnet-5", project: "p", session: "s1", agent: null,
    input: 300000, cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: 100, cost: 1.8, at: new Date(now - HOUR + minutes * 60000).toISOString() }));
  const card = cacheWaste({ calls, project: "p", prices, now });
  assert.match(card.lines[0], /\$2\.43/);
});

// Drives main's check timer with stub checks, which honour and take the shared seat's cooldown the way the real ones do.
function checkRounds(withDefault, rounds, { every = "hour", recent = () => false, step = 2 * HOUR } = {}) {
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const code = main.slice(main.indexOf("function codexCheckDue("), main.indexOf("\nfunction autoCheckInterval("));
  let now = Date.parse("2026-12-01T12:00:00Z");
  let timer = null;
  const ran = [], times = [];
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const folders = ["first", "second"].map(id => ({ id, label: id, source: "codex", codexCheck: true, codexCheckSeat: "shared" }));
  const context = { Date: Clock, ...schedule, settings: { codexCheck: withDefault, codexCheckEvery: every, alertThresholds: [80], extraFolders: folders },
    ledger: { limits: () => ({ codex: null }), codexUsedRecently: (_seat, account) => recent(account) }, powerMonitor: { isOnBatteryPower: () => false },
    windowOpen: () => true, defaultCodexSeat: () => "shared", folderSeat: folder => folder.codexCheckSeat,
    codexTimer: null, codexRun: null, codexCheckStartedAt: null, extraCodexRuns: new Map(), extraCodexStartedAt: new Map(), codexSeatStartedAt: new Map(),
    clearTimeout() {}, setTimeout: fn => { timer = fn; return { unref() {} }; } };
  // Like the real checks, a stub first waits out the shared seat's cooldown.
  const cooling = started => schedule.codexCheckDelay(schedule.codexLatestStart(started, "shared", context.codexSeatStartedAt), now, 0, false) > 0;
  context.runCodexCheck = () => { if (cooling(context.codexCheckStartedAt)) return; ran.push("default"); times.push(now); context.codexCheckStartedAt = now; context.codexSeatStartedAt.set("shared", now); };
  context.runExtraCodexCheck = folder => { if (cooling(context.extraCodexStartedAt.get(folder.id))) return; ran.push(folder.id); times.push(now); context.extraCodexStartedAt.set(folder.id, now); context.codexSeatStartedAt.set("shared", now); };
  vm.runInNewContext(code, context);
  context.scheduleCodexChecks();
  for (let i = 0; i < rounds; i++) {
    timer();
    now += step;
  }
  return { ran, times };
}

test("checks that share a seat take turns at its cooldown", () => {
  assert.deepEqual(checkRounds(false, 4).ran, ["first", "second", "first", "second"]);
  assert.deepEqual(checkRounds(true, 6).ran, ["default", "first", "second", "default", "first", "second"]);
});

test("a folder on a shared seat keeps its own due time when another folder checks more often", () => {
  // Over three hours the busy folder is due every 15 minutes and the quiet one every hour.
  const { ran, times } = checkRounds(false, 36, { every: "auto", recent: account => account === "first", step: 5 * 60000 });
  assert.deepEqual(["first", "second"].map(id => ran.filter(item => item === id).length), [12, 3]);
  assert.ok(times.every((at, i) => i === 0 || at - times[i - 1] >= 5 * 60000));
});
