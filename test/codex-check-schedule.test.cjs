"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { codexCheckInterval, codexCheckDelay, codexLatestStart } = require("../desktop/codex-check-schedule.cjs");

const minutes = n => n * 60000;
test("check intervals follow each account's usage, alerts, choice and battery", () => {
  const interval = (choice, windows, recent, battery) => codexCheckInterval(choice, windows, recent, 80, battery);
  assert.equal(interval("auto", [], false, false), minutes(60));
  assert.equal(interval("auto", [], true, false), minutes(15));
  assert.equal(interval("auto", [{ usedPercent: 80 }], false, false), minutes(15));
  assert.equal(interval("auto", [{ usedPercent: 90 }], false, false), minutes(5));
  assert.equal(interval("auto", [{ usedPercent: 90 }], false, true), minutes(15));
  assert.equal(interval("15min", [], false, false), minutes(15));
  assert.equal(interval("hour", [{ usedPercent: 99 }], true, false), minutes(60));
  assert.equal(interval("unknown", [], false, false), minutes(60));
});

test("recent usage stays with the account and includes seatless default calls", t => {
  const { mkdtempSync, rmSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { join } = require("node:path");
  const { openLedger } = require("../desktop/ledger.cjs");
  const dir = mkdtempSync(join(tmpdir(), "harbor-schedule-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = new Date();
  const call = (extId, account, seat) => ({ source: "codex", extId, at: new Date(now - 1000).toISOString(),
    provider: "fixture", model: "fixture", client: "fixture", endpoint: "codex", status: 200, input: 10, output: 1, account, seat });
  ledger.insert([call("default", null, null), call("other", "other", null)]);
  assert.equal(ledger.codexUsedRecently("default-seat", null, true, now), true);
  assert.equal(ledger.codexUsedRecently("other-seat", "other", false, now), true);
  assert.equal(ledger.codexUsedRecently("third-seat", "third", false, now), false);
});

test("saved unknown or missing frequency falls back to auto", () => {
  const vm = require("node:vm");
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const code = main.slice(main.indexOf("function readSettings()"), main.indexOf("\nfunction saveSettings("));
  const context = { DEFAULTS: { sources: {}, codexCheckEvery: "auto" }, directory: "/fixture", join, remote: {}, saved: {} };
  context.readFileSync = () => JSON.stringify(context.saved);
  const readSettings = vm.runInNewContext((main.match(/^const (?:RUN_OUT_WARNINGS|ADVICE_LEVELS) = .*;$/gm) ?? []).join("\n") + "\n" + code + "\nreadSettings", context);
  assert.equal(readSettings().codexCheckEvery, "auto");
  context.saved.codexCheckEvery = "invalid";
  assert.equal(readSettings().codexCheckEvery, "auto");
  context.saved.codexCheckEvery = "hour";
  assert.equal(readSettings().codexCheckEvery, "hour");
});

test("due checks use the selected account's windows and recent usage", () => {
  const vm = require("node:vm");
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const code = main.slice(main.indexOf("function codexCheckDue("), main.indexOf("\nfunction runExtraCodexChecks()"));
  let battery = false;
  const now = Date.now();
  const context = { Date, settings: { codexCheckEvery: "auto", alertThresholds: [80] }, codexCheckInterval,
    powerMonitor: { isOnBatteryPower: () => battery }, ledger: {
      limits: () => ({ codex: { windows: [{ usedPercent: 20 }], bySeat: [{ seat: "other", windows: [{ usedPercent: 90 }] }] } }),
      codexUsedRecently: (_seat, account) => account === "active",
    } };
  const due = vm.runInNewContext(code + "\ncodexCheckDue", context);
  const last = new Date(now - 6 * 60000).toISOString();
  assert.equal(due(last, "default", null, true), false);
  assert.equal(due(last, "other", "other", false), true);
  battery = true;
  assert.equal(due(last, "other", "other", false), false);
  assert.equal(due(new Date(now - 16 * 60000).toISOString(), "active", "active", false), true);
});

test("checks schedule from their start and recover a default seat without a live limit", async () => {
  const vm = require("node:vm");
  const { readFileSync } = require("node:fs");
  const { join, resolve } = require("node:path");
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const part = (start, end) => { const a = main.indexOf(start); const b = main.indexOf(end, a); assert.ok(a >= 0 && b > a); return main.slice(a, b); };
  let now = Date.parse("2026-12-01T12:00:00Z"), finish;
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const home = { kind: "codex", isDefault: true, dir: "/fixture/default" };
  const context = { Date: Clock, Promise, resolve, process: { env: {} }, scanHome: "/fixture", homes: [home],
    homeSeats: new Map([[home.dir, { seat: "verified" }]]), settings: { codexCheck: true, codexCheckEvery: "auto", alertThresholds: [80] },
    codexRun: null, codexCheck: {}, codexCheckStartedAt: null, quitting: { signal: {} }, codexPath: () => "/fixture/codex",
    checkCodex: () => new Promise(done => { finish = done; }), notify() {}, errorLog: { write() {} }, checkAlerts() {},
    ledger: { limits: () => ({ codex: null }), codexUsedRecently: seat => seat === "verified" },
    codexCheckInterval, codexCheckDelay, codexLatestStart, codexSeatStartedAt: new Map(), powerMonitor: { isOnBatteryPower: () => false } };
  vm.runInNewContext(part("function runCodexCheck()", "\n\n// Bind consent") + "\n" +
    part("function defaultCodexSeat()", "\nfunction runExtraCodexChecks()"), context);
  const pending = context.runCodexCheck();
  now += 1000; finish({ error: "fixture" }); await pending;
  assert.equal(context.codexCheckStartedAt, now - 1000);
  assert.equal(context.defaultCodexSeat(), "verified");
  now += 15 * 60000 - 1000;
  assert.equal(context.codexCheckDue(context.codexCheckStartedAt, context.defaultCodexSeat(), null, true), true);
});

test("extra account checks retain start time after completion", async () => {
  const vm = require("node:vm");
  const { readFileSync } = require("node:fs");
  const { resolve, join } = require("node:path");
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const start = main.indexOf("function runExtraCodexCheck(folder)");
  const end = main.indexOf("\nfunction stopExtraCodexCheck", start);
  let now = Date.parse("2026-12-01T12:00:00Z"), finish;
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const folder = { id: "fixture", source: "codex", path: "/fixture", codexCheck: true };
  const context = { Date: Clock, AbortController, AbortSignal, resolve, settings: { extraFolders: [folder] },
    extraCodexRuns: new Map(), extraCodexStatus: new Map(), extraCodexStartedAt: new Map(), codexSeatStartedAt: new Map(), homeSeats: new Map(), codexCheckDelay, codexLatestStart,
    powerMonitor: { isOnBatteryPower: () => false }, quitting: { signal: new AbortController().signal },
    sameCodexFolder: () => true, codexPath: () => "/fixture/codex", notify() {}, errorLog: { write() {} },
    checkCodex: () => new Promise(done => { finish = done; }) };
  vm.runInNewContext(main.slice(start, end), context);
  context.runExtraCodexCheck(folder);
  now += 1000; finish({ error: "fixture" });
  await new Promise(done => setImmediate(done));
  const status = context.extraCodexStatus.get("fixture");
  assert.equal(status.startedAt, now - 1000);
  assert.equal(Date.parse(status.lastAt), now);
});

test("off-grid deadlines and manual retries respect the power-aware floor", () => {
  const { codexCheckDelay } = require("../desktop/codex-check-schedule.cjs");
  const started = Date.parse("2026-12-01T12:01:00Z");
  assert.equal(codexCheckDelay(started, started, 300000, false), 300000);
  assert.equal(codexCheckDelay(started, started + 299000, 300000, false), 1000);
  assert.equal(codexCheckDelay(started, started + 300000, 300000, false), 0);
  assert.equal(codexCheckDelay(started, started + 300000, 300000, true), 600000);
  assert.equal(codexCheckDelay(started, started + 900000, 300000, true), 0);
  assert.equal(codexCheckDelay(null, started, 300000, false), 0);
});

test("automatic checks arm a deadline relative to an off-grid start", () => {
  const vm = require("node:vm");
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  let now = Date.parse("2026-12-01T12:01:00Z"), scheduled, started = 0;
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const context = { Date: Clock, codexTimer: null, codexRun: null, codexCheckStartedAt: now,
    settings: { codexCheck: true, codexCheckEvery: "auto", alertThresholds: [80], extraFolders: [] },
    ledger: { limits: () => ({ codex: { windows: [{ usedPercent: 95 }] } }), codexUsedRecently: () => false },
    homes: [], homeSeats: new Map(), extraCodexRuns: new Map(), extraCodexStartedAt: new Map(),
    windowOpen: () => true, powerMonitor: { isOnBatteryPower: () => false }, codexCheckInterval, codexCheckDelay, codexLatestStart, codexSeatStartedAt: new Map(),
    setTimeout: (fn, ms) => { scheduled = { fn, ms, unref() { return this; } }; return scheduled; }, clearTimeout() {},
    runCodexCheck: () => { started++; context.codexCheckStartedAt = now; }, runExtraCodexChecks() {} };
  const due = main.slice(main.indexOf("function defaultCodexSeat()"), main.indexOf("\nfunction runExtraCodexChecks()"));
  const schedule = main.slice(main.indexOf("function scheduleCodexChecks("), main.indexOf("\n// A symlinked folder"));
  vm.runInNewContext(due + "\n" + schedule, context);
  context.scheduleCodexChecks();
  assert.equal(scheduled.ms, 300000);
  now += 300000; scheduled.fn();
  assert.equal(started, 1);
  assert.equal(new Date(now).toISOString(), "2026-12-01T12:06:00.000Z");
  assert.equal(scheduled.ms, 300000);
});

test("manual repeats and re-enabling remain throttled on battery", async () => {
  const vm = require("node:vm");
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const code = main.slice(main.indexOf("function runCodexCheck()"), main.indexOf("\n\n// Bind consent"));
  let now = Date.parse("2026-12-01T12:01:00Z"), runs = 0;
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const context = { Date: Clock, Promise, codexCheckDelay, codexLatestStart, codexSeatStartedAt: new Map(), defaultCodexSeat: () => null, codexRun: null, codexCheck: {}, codexCheckStartedAt: null,
    settings: { codexCheck: true }, powerMonitor: { isOnBatteryPower: () => true }, quitting: { signal: {} },
    codexPath: () => "/fixture", checkCodex: async () => { runs++; return { error: "fixture" }; }, notify() {}, errorLog: { write() {} } };
  vm.runInNewContext(code, context);
  await context.runCodexCheck();
  now += 300000;
  assert.ok((await context.runCodexCheck()).throttledUntil);
  context.settings.codexCheck = false;
  await context.runCodexCheck();
  context.settings.codexCheck = true;
  assert.ok((await context.runCodexCheck()).throttledUntil);
  assert.equal(runs, 1);
  now += 600000;
  await context.runCodexCheck();
  assert.equal(runs, 2);
});

test("shared account aliases use the latest start across folders", () => {
  const { codexLatestStart } = require("../desktop/codex-check-schedule.cjs");
  const starts = new Map([["account-seat", 200000]]);
  assert.equal(codexLatestStart(100000, "account-seat", starts), 200000);
  assert.equal(codexLatestStart(300000, "account-seat", starts), 300000);
  assert.equal(codexLatestStart(null, "other-seat", starts), null);
});

test("two folders with the same verified seat cannot start checks together", () => {
  const vm = require("node:vm");
  const { readFileSync } = require("node:fs");
  const { resolve, join } = require("node:path");
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const code = main.slice(main.indexOf("function runExtraCodexCheck(folder)"), main.indexOf("\nfunction stopExtraCodexCheck"));
  const folders = ["first", "second"].map(id => ({ id, source: "codex", path: "/fixture/" + id, codexCheck: true, codexCheckSeat: "shared" }));
  let runs = 0;
  const context = { Date, AbortController, AbortSignal, resolve, settings: { extraFolders: folders }, codexCheckDelay, codexLatestStart,
    extraCodexRuns: new Map(), extraCodexStatus: new Map(), extraCodexStartedAt: new Map(), codexSeatStartedAt: new Map(), homeSeats: new Map(),
    quitting: { signal: new AbortController().signal }, sameCodexFolder: () => true, codexPath: () => "/fixture/codex",
    powerMonitor: { isOnBatteryPower: () => false }, checkCodex: () => { runs++; return new Promise(() => {}); } };
  vm.runInNewContext(code, context);
  context.runExtraCodexCheck(folders[0]);
  context.runExtraCodexCheck(folders[1]);
  assert.equal(runs, 1);
});

test("re-enabled folders use their remembered seat and no-run timers back off", () => {
  const vm = require("node:vm");
  const { readFileSync } = require("node:fs");
  const { resolve, join } = require("node:path");
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  let now = Date.parse("2026-12-01T12:00:00Z"), scheduled, runs = 0, allowRun = true;
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const folder = { id: "fixture", source: "codex", path: "/fixture/account", label: "fixture", codexCheck: true };
  const context = { Date: Clock, resolve, codexTimer: null, codexRun: null, codexCheckStartedAt: null,
    settings: { codexCheck: false, codexCheckEvery: "auto", alertThresholds: [80], extraFolders: [folder] },
    ledger: { limits: () => ({ codex: { bySeat: [{ seat: "remembered", windows: [{ usedPercent: 95 }] }] } }), codexUsedRecently: () => false },
    homes: [], homeSeats: new Map([[resolve(folder.path), { seat: "remembered" }]]), extraCodexRuns: new Map(), extraCodexStartedAt: new Map([[folder.id, now]]),
    codexSeatStartedAt: new Map(), windowOpen: () => true, powerMonitor: { isOnBatteryPower: () => false },
    codexCheckInterval, codexCheckDelay, codexLatestStart,
    setTimeout: (fn, ms) => (scheduled = { fn, ms, unref() { return this; } }), clearTimeout() {},
    runExtraCodexCheck: () => { if (allowRun) { runs++; context.extraCodexStartedAt.set(folder.id, now); context.extraCodexRuns.set(folder.id, {}); } } };
  vm.runInNewContext(main.slice(main.indexOf("function defaultCodexSeat()"), main.indexOf("\n// A symlinked folder")), context);
  context.scheduleCodexChecks();
  assert.equal(scheduled.ms, minutes(5));
  now += minutes(5); scheduled.fn();
  assert.equal(runs, 1);
  context.extraCodexRuns.clear();
  allowRun = false;
  context.scheduleCodexChecks();
  now += minutes(5); scheduled.fn();
  assert.equal(runs, 1);
  assert.ok(scheduled.ms >= minutes(5));
});

test("autoCheckInterval reports shortest active interval and renderAccounts updates the Auto label", () => {
  const vm = require("node:vm");
  const { readFileSync } = require("node:fs");
  const { resolve, join } = require("node:path");
  const { page, APP } = require("./page.cjs");
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const now = Date.parse("2026-12-01T12:00:00Z");
  const folder = { id: "work", source: "codex", path: "/fixture/work", label: "work", codexCheck: true };
  const context = { Date, resolve, codexTimer: null, codexRun: null, codexCheckStartedAt: null,
    settings: { codexCheck: false, codexCheckEvery: "auto", alertThresholds: [80], extraFolders: [] },
    ledger: {
      limits: () => ({ codex: { seat: "def", windows: [{ usedPercent: 85 }], bySeat: [{ seat: "def", windows: [{ usedPercent: 85 }] }, { seat: "work", windows: [{ usedPercent: 95 }] }] } }),
      codexUsedRecently: () => false,
    },
    homes: [], homeSeats: new Map([[resolve(folder.path), { seat: "work" }]]), extraCodexRuns: new Map(), extraCodexStartedAt: new Map(),
    codexSeatStartedAt: new Map(), windowOpen: () => true, powerMonitor: { isOnBatteryPower: () => false },
    codexCheckInterval, codexCheckDelay, codexLatestStart, setTimeout() {}, clearTimeout() {}, runCodexCheck() {}, runExtraCodexChecks() {} };
  vm.runInNewContext(main.slice(main.indexOf("function defaultCodexSeat()"), main.indexOf("\n// A symlinked folder")), context);
  assert.equal(context.autoCheckInterval(new Date(now)), null);
  context.settings.codexCheck = true;
  assert.equal(context.autoCheckInterval(new Date(now)), minutes(15));
  context.settings.extraFolders = [folder];
  assert.equal(context.autoCheckInterval(new Date(now)), minutes(5));

  const stub = page();
  vm.runInNewContext(APP, stub.window);
  stub.window.app.state = { accounts: [], sources: [], settings: { codexCheckEvery: "auto" }, codexCheck: { enabled: true, autoIntervalMs: minutes(15) } };
  stub.window.app.render();
  assert.equal(stub.get("codex-check-auto").textContent, "Auto (now: every 15 minutes)");

  stub.window.app.state = { accounts: [], sources: [], settings: { codexCheckEvery: "auto" }, codexCheck: { enabled: false, autoIntervalMs: null } };
  stub.window.app.render();
  assert.equal(stub.get("codex-check-auto").textContent, "Auto (5 to 60 minutes, faster near the limit)");
});

test("renderAccounts disables frequency controls while account checks are off", () => {
  const vm = require("node:vm");
  const { page, APP } = require("./page.cjs");
  const stub = page();
  vm.runInNewContext(APP, stub.window);

  stub.window.app.state = { accounts: [], sources: [], settings: { codexCheckEvery: "auto" }, codexCheck: { enabled: false, autoIntervalMs: null } };
  stub.window.app.render();
  assert.equal(stub.get("codex-check-every").disabled, true);
  assert.equal(stub.get("codex-check-now").disabled, true);

  stub.window.app.state = { accounts: [], sources: [], settings: { codexCheckEvery: "auto" }, codexCheck: { enabled: true, autoIntervalMs: minutes(15) } };
  stub.window.app.render();
  assert.equal(stub.get("codex-check-every").disabled, false);
  assert.equal(stub.get("codex-check-now").disabled, false);

  stub.window.app.state = {
    accounts: [{ id: "work", label: "Work", kind: "codex", found: true, codexCheck: true, seats: [] }],
    sources: [], settings: { codexCheckEvery: "auto" }, codexCheck: { enabled: false, autoIntervalMs: minutes(5) },
  };
  stub.window.app.render();
  assert.equal(stub.get("codex-check-every").disabled, false);
  assert.equal(stub.get("codex-check-now").disabled, true);
});

test("the 30 second tick keeps the account check time counting up", () => {
  const vm = require("node:vm");
  const { page, APP } = require("./page.cjs");
  const stub = page();
  const ticks = [];
  stub.window.setInterval = (fn, ms) => { ticks.push({ fn, ms }); };
  vm.runInNewContext(APP, stub.window);
  const start = Date.now();
  const clock = at => vm.runInContext(`Date.now = () => ${at}`, stub.window);
  clock(start);
  stub.window.app.state = { accounts: [], sources: [], settings: { codexCheckEvery: "auto" },
    codexCheck: { enabled: true, autoIntervalMs: minutes(15), lastAt: new Date(start - 21000).toISOString() } };
  stub.window.app.render();
  assert.equal(stub.get("codex-check-state").textContent, "Codex answered 21 seconds ago.");
  // No new state arrives, only the clock moves on and the tick fires.
  clock(start + 99000);
  ticks.find(tick => tick.ms === 30000).fn();
  assert.equal(stub.get("codex-check-state").textContent, "Codex answered 2 minutes ago.");
});
