"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const { join } = require("node:path");
const { readFileSync } = require("node:fs");
const helpers = import(pathToFileURL(join(__dirname, "../extensions/gnome/format.js")));

test("indicator parses arrays and rejects invalid output", async () => {
  const { parseLimits } = await helpers;
  assert.deepEqual(parseLimits("[]"), []);
  assert.throws(() => parseLimits("{}"));
  assert.throws(() => parseLimits("[null]"));
  assert.throws(() => parseLimits("not json"));
  const valid = { provider: "sample", account: "One", window: "daily", usedPercent: null, unlimited: true, usedSince: false, resetsAt: null, kind: "actual" };
  assert.deepEqual(parseLimits(JSON.stringify([valid])), [valid]);
  assert.equal(parseLimits(JSON.stringify([{ ...valid, usedPercent: 10 }]))[0].usedPercent, 10);
  for (const change of [{ usedPercent: "broken" }, { unlimited: "true" }, { usedSince: "false" }, { resetsAt: "invalid" }, { kind: "unknown" }, { account: 1 }]) {
    assert.throws(() => parseLimits(JSON.stringify([{ ...valid, ...change }])));
  }
});

test("indicator shows tightest current limit and every account", async () => {
  const { formatLimits } = await helpers;
  const rows = [{ provider: "sample", account: "One", window: "daily", usedPercent: 25 }, { provider: "sample", account: "Two", window: "weekly", usedPercent: 80, kind: "estimate" }];
  assert.deepEqual(formatLimits(rows), { panel: "Usage: 80% · estimate", lines: ["sample / One / daily: 25% used", "sample / Two / weekly: 80% used (estimate)"] });
});

test("indicator distinguishes missing, unlimited and stale readings", async () => {
  const { formatLimits } = await helpers;
  assert.equal(formatLimits([]).panel, "Usage: unavailable");
  assert.equal(formatLimits([{ unlimited: true }]).panel, "Usage: unlimited");
  assert.equal(formatLimits([{ usedPercent: null }]).panel, "Usage: unavailable");
  const result = formatLimits([{ usedPercent: 95, usedSince: true }, { usedPercent: 40 }, { unlimited: true, resetsAt: "2020-01-01T00:00:00Z" }], Date.parse("2021-01-01T00:00:00Z"));
  assert.equal(result.panel, "Usage: 40% · incomplete");
  assert.match(result.lines[0], /stale/);
  assert.match(result.lines[2], /unlimited \(stale\)/);
});

test("the installed extension includes the repository license notice", () => {
  const root = join(__dirname, "..");
  assert.equal(readFileSync(join(root, "extensions/gnome/LICENSE"), "utf8"), readFileSync(join(root, "LICENSE"), "utf8"));
});
