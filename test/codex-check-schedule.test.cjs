"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { codexCheckInterval } = require("../desktop/codex-check-schedule.cjs");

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
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8");
  const code = main.slice(main.indexOf("function readSettings()"), main.indexOf("\nfunction saveSettings("));
  const context = { DEFAULTS: { sources: {}, codexCheckEvery: "auto" }, directory: "/fixture", join, remote: {}, saved: {} };
  context.readFileSync = () => JSON.stringify(context.saved);
  const readSettings = vm.runInNewContext(code + "\nreadSettings", context);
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
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8");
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
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8");
  const part = (start, end) => { const a = main.indexOf(start); const b = main.indexOf(end, a); assert.ok(a >= 0 && b > a); return main.slice(a, b); };
  let now = Date.parse("2026-12-01T12:00:00Z"), finish;
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const home = { kind: "codex", isDefault: true, dir: "/fixture/default" };
  const context = { Date: Clock, Promise, resolve, process: { env: {} }, scanHome: "/fixture", homes: [home],
    homeSeats: new Map([[home.dir, { seat: "verified" }]]), settings: { codexCheck: true, codexCheckEvery: "auto", alertThresholds: [80] },
    codexRun: null, codexCheck: {}, codexCheckStartedAt: null, quitting: { signal: {} }, codexPath: () => "/fixture/codex",
    checkCodex: () => new Promise(done => { finish = done; }), notify() {}, checkAlerts() {},
    ledger: { limits: () => ({ codex: null }), codexUsedRecently: seat => seat === "verified" },
    codexCheckInterval, powerMonitor: { isOnBatteryPower: () => false } };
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
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8");
  const start = main.indexOf("function runExtraCodexCheck(folder)");
  const end = main.indexOf("\nfunction stopExtraCodexCheck", start);
  let now = Date.parse("2026-12-01T12:00:00Z"), finish;
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const folder = { id: "fixture", source: "codex", path: "/fixture", codexCheck: true };
  const context = { Date: Clock, AbortController, AbortSignal, resolve, settings: { extraFolders: [folder] },
    extraCodexRuns: new Map(), extraCodexStatus: new Map(), quitting: { signal: new AbortController().signal },
    sameCodexFolder: () => true, codexPath: () => "/fixture/codex", notify() {},
    checkCodex: () => new Promise(done => { finish = done; }) };
  vm.runInNewContext(main.slice(start, end), context);
  context.runExtraCodexCheck(folder);
  now += 1000; finish({ error: "fixture" });
  await new Promise(done => setImmediate(done));
  const status = context.extraCodexStatus.get("fixture");
  assert.equal(status.startedAt, now - 1000);
  assert.equal(Date.parse(status.lastAt), now);
});
