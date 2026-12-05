"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseLimits, formatLimits } = require("../extensions/vscode/limits.cjs");

const now = Date.parse("2026-12-05T12:00:00Z");
const row = { provider: "tool-a", account: "Work", window: "daily", usedPercent: 25, readAt: "2026-12-05T11:00:00Z", start: "2026-12-05T00:00:00Z", resetsAt: "2026-12-06T00:00:00Z" };

test("parses CLI arrays and rejects invalid responses", () => {
  assert.deepEqual(parseLimits(JSON.stringify([row])), [row]);
  for (const input of ["bad", "{}", "[null]"]) assert.throws(() => parseLimits(input));
});
test("shows the tightest finite limit and its identity", () => {
  const result = formatLimits([row, { ...row, account: "Other", usedPercent: 87.5 }, { ...row, unlimited: true, usedPercent: 99 }], now);
  assert.equal(result.text, "Usage: 87.5%");
  assert.match(result.tooltip, /tool-a \/ Other \/ daily/);
});
test("distinguishes missing, unlimited, estimated and stale data", () => {
  assert.match(formatLimits([], now).text, /unavailable/);
  assert.equal(formatLimits([{ unlimited: true }], now).text, "Usage: unlimited");
  assert.equal(formatLimits([{ unlimited: true, usedSince: true }], now).text, "Usage: unlimited (stale)");
  assert.match(formatLimits([row, { ...row, usedPercent: 10, usedSince: true }], now).text, /stale/);
  assert.match(formatLimits([{ ...row, kind: "estimate", usedSince: true }, { usedPercent: null }], now).text, /estimate, stale, incomplete/);
  assert.match(formatLimits([{ ...row, readAt: "2026-12-03T00:00:00Z" }], now).text, /stale/);
  assert.match(formatLimits([{ ...row, resetsAt: "2026-12-05T11:30:00Z" }], now).text, /stale/);
  assert.match(formatLimits([{ usedPercent: null }], now).tooltip, /No usable/);
});
