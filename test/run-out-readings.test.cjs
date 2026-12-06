"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openLedger } = require("../desktop/ledger.cjs");
const { alertsToSend } = require("../desktop/alerts.cjs");

test("run-out alerts need two readings in each window", t => {
  const ledger = openLedger(":memory:");
  t.after(() => ledger.close());
  const hour = 3600000;
  const start = Date.parse("2026-11-20T00:00:00.000Z");
  const iso = ms => new Date(ms).toISOString();
  const read = (at, reset, percent) => ledger.setLimit("claude", { at: iso(at), windows: [
    { name: "5 hour", usedPercent: percent, windowMinutes: 300, resetsAt: iso(reset) }] });
  let alerted = {};
  const check = at => {
    const limits = ledger.limits(new Date(at));
    const result = alertsToSend(limits, [], alerted, [["claude", "Claude"]], true, true,
      (source, seat, window) => ledger.hasLimitReadings(source, seat, window));
    alerted = result.alerted;
    return result.send.length;
  };
  read(start + hour, start + 5 * hour, 50);
  assert.equal(check(start + hour), 0);
  read(start + 2 * hour, start + 5 * hour, 60);
  assert.equal(check(start + 2 * hour), 1);
  assert.equal(check(start + 2 * hour), 0);
  read(start + 6 * hour, start + 10 * hour, 50);
  assert.equal(check(start + 6 * hour), 0);
  read(start + 7 * hour, start + 10 * hour, 60);
  assert.equal(check(start + 7 * hour), 1);
});
