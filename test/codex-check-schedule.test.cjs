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
