"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { tmpdir } = require("node:os");
const { readClaudeCache, readClaudeAppHistory } = require("../desktop/claude-cache.cjs");

const FETCHED = Date.parse("2026-03-01T10:00:00Z");

function home(t) {
  const root = mkdtempSync(join(tmpdir(), "harbor claude cache "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
}

// Synthetic values in the shape of a real cachedUsageUtilization key, beside account keys that must never come back.
const window = (utilization, resetsAt) => ({ utilization, resets_at: resetsAt, limit_dollars: null, used_dollars: null, remaining_dollars: null, locked_reason: null });
const settings = (cache) => ({
  oauthAccount: { emailAddress: "someone@example.com", organizationUuid: "org-fixture" },
  userID: "user-fixture",
  cachedUsageUtilization: cache,
});
const cache = (utilization, fetchedAtMs = FETCHED) => ({ fetchedAtMs, accountUuid: "account-fixture", utilization });
const fullUtilization = () => ({
  five_hour: window(12, null),
  seven_day: window(47, "2026-03-05T08:00:00.000000+00:00"),
  seven_day_opus: null, seven_day_sonnet: null,
  extra_usage: { is_enabled: false, monthly_limit: 0, used_credits: 0, utilization: 0, currency: "USD" },
  limits: [{ kind: "weekly", group: "all", percent: 47, severity: "normal", resets_at: "2026-03-05T08:00:00Z", scope: null, is_active: true }],
});

test("readClaudeCache returns only the two windows from the cached key", t => {
  const file = write(join(home(t), ".claude.json"), settings(cache(fullUtilization())));
  assert.deepEqual(readClaudeCache(file), {
    origin: "claude-cache",
    observedAt: "2026-03-01T10:00:00.000Z",
    windows: [
      { name: "5 hour", usedPercent: 12, resetsAt: null, windowMinutes: 300 },
      { name: "weekly", usedPercent: 47, resetsAt: "2026-03-05T08:00:00.000Z", windowMinutes: 10080 },
    ],
  });
});

test("readClaudeCache keeps a window that is present when the other is missing", t => {
  const file = write(join(home(t), ".claude.json"), settings(cache({ five_hour: null, seven_day: window(3, "not a date") })));
  assert.deepEqual(readClaudeCache(file).windows, [{ name: "weekly", usedPercent: 3, resetsAt: null, windowMinutes: 10080 }]);
});

test("readClaudeCache returns null on anything unexpected and never throws", t => {
  const root = home(t);
  const cases = [
    "{ not json",
    "null",
    "[]",
    { userID: "user-fixture" },
    settings(null),
    settings("text"),
    settings(cache(null)),
    settings(cache([])),
    settings(cache({ five_hour: window("12", null), seven_day: window(-1, null) })),
    settings(cache(fullUtilization(), "1772359200000")),
    settings({ accountUuid: "account-fixture", utilization: fullUtilization() }),
    settings(cache(fullUtilization(), 1e20)),
  ];
  cases.forEach((value, index) => assert.equal(readClaudeCache(write(join(root, `${index}.json`), value)), null, `case ${index}`));
  assert.equal(readClaudeCache(join(root, "missing.json")), null);
  assert.equal(readClaudeCache(root), null);
  assert.equal(readClaudeCache(undefined), null);
});

const historyFile = (root, platform) => join(root, ...{
  darwin: ["Library", "Application Support"],
  win32: ["AppData", "Roaming"],
  linux: [".config"],
}[platform], "Claude", "plan-usage-history.json");

// Synthetic samples in the shape of the desktop app file, out of order and from two orgs.
const history = {
  version: 1,
  samples: [
    { t: Date.parse("2026-03-01T09:00:00Z"), org: "org-a", u: { fh: 20, sd: 40 } },
    { t: Date.parse("2026-03-01T11:30:00Z"), org: "org-b", u: { fh: 35, sd: 41, xu: 0.5 } },
    { t: Date.parse("2026-03-01T10:00:00Z"), org: "org-a", u: { fh: 25, sd: 40, xu: 0 } },
  ],
};

test("readClaudeAppHistory returns the newest sample and its org on each system path", t => {
  for (const platform of ["darwin", "win32", "linux"]) {
    const root = home(t);
    write(historyFile(root, platform), history);
    assert.deepEqual(readClaudeAppHistory({ home: root, platform }), {
      origin: "claude-app",
      observedAt: "2026-03-01T11:30:00.000Z",
      org: "org-b",
      windows: [
        { name: "5 hour", usedPercent: 35, resetsAt: null, windowMinutes: 300 },
        { name: "weekly", usedPercent: 41, resetsAt: null, windowMinutes: 10080 },
      ],
    }, platform);
  }
});

test("readClaudeAppHistory skips broken samples and returns null on anything unexpected", t => {
  const root = home(t);
  const file = historyFile(root, "darwin");
  write(file, { samples: [{ t: "1", u: { fh: 99, sd: 99 } }, { t: 1772359200000, u: null }, { t: 1772355600000, u: { sd: 7 } }] });
  assert.deepEqual(readClaudeAppHistory({ home: root, platform: "darwin" }), {
    origin: "claude-app", observedAt: "2026-03-01T09:00:00.000Z", org: null, windows: [{ name: "weekly", usedPercent: 7, resetsAt: null, windowMinutes: 10080 }],
  });
  // An org that is not text counts as none, so it can never match a folder's seat.
  for (const org of [7, "", { id: "org-a" }]) {
    write(file, { samples: [{ t: 1772355600000, org, u: { sd: 7 } }] });
    assert.equal(readClaudeAppHistory({ home: root, platform: "darwin" }).org, null, JSON.stringify(org));
  }
  for (const value of ["{ not json", "null", "[]", { samples: {} }, { samples: [] }, { samples: [null, 3, "x"] }, { samples: [{ t: 1, u: { fh: "1" } }] }]) {
    write(file, value);
    assert.equal(readClaudeAppHistory({ home: root, platform: "darwin" }), null, JSON.stringify(value));
  }
  assert.equal(readClaudeAppHistory({ home: join(root, "nobody"), platform: "darwin" }), null);
  assert.equal(readClaudeAppHistory({}), null);
  assert.equal(readClaudeAppHistory(null), null);
  assert.equal(readClaudeAppHistory(), null);
});
