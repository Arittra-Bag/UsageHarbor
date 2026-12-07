"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { summarize } = require("../desktop/limit-headline.js");
const { page, APP } = require("./page.cjs");

const updatedAt = "2026-12-07T09:00:00.000Z";
const early = "2026-12-07T10:00:00.000Z";
const late = "2026-12-07T11:00:00.000Z";
const reset = "2026-12-07T13:00:00.000Z";
const limitSources = { claude: "claude-code", codex: "codex" };
const window = (usedPercent, runOutAt = null) => ({ name: "5 hour", windowMinutes: 300, usedPercent, resetsAt: reset, runOutAt });
const reading = (seat, ...windows) => ({ seat, kind: "actual", windows });
const provider = (...bySeat) => ({ ...bySeat[0], bySeat });
const summary = (limits, extra) => summarize({ limitSources, limits, updatedAt, ...extra });

test("exact percentage ties keep reading order, and equal projections do not imply a different account is first", () => {
  const codex = reading("work", window(80.4, early));
  const claude = reading("work", window(80.4, early));
  const result = summary({ claude, codex });
  assert.equal(result.closest.reading, claude);
  assert.equal(result.closest.resetsAt, reset);
  assert.equal(result.closest.runOutAt, early);
  assert.equal(result.earliest, null);
  assert.equal(result.current, 2);
  assert.equal(result.total, 2);
  assert.equal(summary({ claude, codex: reading("work", window(80.49)) }).closest.kind, "codex");
});

test("an account's first projection can come from a different window than its closest limit", () => {
  const weekly = { ...window(80, early), name: "weekly" };
  const claude = reading("work", window(95, late), weekly);
  const result = summary({ claude, codex: reading(null, window(75, late)) });
  assert.equal(result.closest.window.name, "5 hour");
  assert.equal(result.closest.runOutAt, late);
  assert.equal(result.closestRunOut.window, weekly);
  assert.equal(result.closestRunOut.runOutAt, early);
  assert.equal(result.earliest, null);
});

test("empty, stale and estimated readings never become a current reading or projection", () => {
  assert.deepEqual(summary({}), { closest: null, closestRunOut: null, earliest: null, current: 0, total: 0 });
  const result = summary({ claude: { kind: "estimate", windows: [window(90, early)] }, codex: reading("unknown", window(null)) }, {
    accounts: [{ kind: "codex", label: "Offered", added: false, seats: [] }],
    staleLimits: { codex: [{ seat: "stale", windows: ["weekly"] }] },
  });
  assert.deepEqual(result, { closest: null, closestRunOut: null, earliest: null, current: 0, total: 3 });
});

test("a live closest account with no projection can differ from the earliest run-out", () => {
  const closest = reading("work", window(90));
  const other = reading("personal", window(70, early));
  const result = summary({ codex: provider(closest, other) });
  assert.equal(result.closest.reading, closest);
  assert.equal(result.closestRunOut, null);
  assert.equal(result.earliest.reading, other);
  assert.equal(result.earliest.runOutAt, early);
  assert.equal(result.current, 2);
  assert.equal(result.total, 2);
});

test("a server row does not share a seat or projection with a local account", () => {
  const local = reading("shared", window(85, late));
  const server = { ...reading("shared", window(65, early)), server: "devbox" };
  const result = summary({ codex: provider(local, server) }, {
    accounts: [{ kind: "codex", isDefault: true, seats: [{ seat: "shared" }] }],
  });
  assert.equal(result.closest.reading, local);
  assert.equal(result.earliest.reading, server);
  assert.equal(result.current, 2);
  assert.equal(result.total, 2);
});

test("coverage counts the default account once and distinguishes snapshots from current readings", () => {
  const snapshot = { ...reading("work", window(96, early)), usedSince: true };
  const defaultReading = reading(null, window(35));
  const result = summary({ codex: provider(defaultReading, snapshot) }, { accounts: [
    { kind: "codex", isDefault: true, seats: [{ seat: "default" }] },
    { kind: "codex", seats: [{ seat: "work" }, { seat: "folder", folderOnly: true }] },
    { kind: "codex", seats: [] },
  ], staleLimits: { codex: [{ seat: "folder", windows: ["weekly"] }] } });
  assert.equal(result.closest.reading, snapshot);
  assert.equal(result.closest.snapshot, true);
  assert.equal(result.closest.runOutAt, null);
  assert.equal(result.current, 1);
  assert.equal(result.total, 4);
});

test("an unknown folder log stays separate from a verified seat for the same folder", () => {
  const checked = reading("verified", window(80, late));
  const unknown = reading("folder", window(70, early));
  const result = summary({ codex: provider(checked, unknown) }, { accounts: [
    { kind: "codex", seats: [{ seat: "verified" }, { seat: "folder", folderOnly: true }] },
  ] });
  assert.equal(result.closest.reading, checked);
  assert.equal(result.earliest.reading, unknown);
  assert.equal(result.current, 2);
  assert.equal(result.total, 2);
});

test("the current default reading supplies a missing default seat", () => {
  const result = summary({ codex: reading("reported", window(50)) }, {
    accounts: [{ kind: "codex", isDefault: true, seats: [] }],
    staleLimits: { codex: [{ windows: ["weekly"] }] },
  });
  assert.equal(result.current, 1);
  assert.equal(result.total, 1);
});

test("Overview names the earliest projection and shows no-usage and elapsed states without a forecast", () => {
  const stub = page();
  vm.runInNewContext(APP, stub.window);
  const render = (limits, accounts) => {
    stub.window.app.state = { updatedAt, limits, accounts };
    stub.window.app.render();
    return stub.get("limit-headline").textContent;
  };
  const formatTime = time => vm.runInNewContext(`when(${JSON.stringify(time)})`, stub.window);
  const codex = reading(null, window(90));
  const claude = reading(null, window(70, early));
  assert.equal(render({ codex, claude }), `Closest known is Codex (This computer) at 90% of its 5 hour limit used, with a reset ${formatTime(reset)} and no reliable run-out estimate, while the earliest projected run-out is for Claude Code (This computer) ${formatTime(early)} (2 of 2 accounts have a current limit reading).`);
  assert.match(render({ codex: reading(null, window(0, early)) }), /no usage recorded yet/);
  assert.match(render({ claude: reading(null, { ...window(80, early), projectedRunOutPassed: true }) }), /at last reading.*likely at the limit.*0 of 1 account/);
  assert.equal(render({}, [{ kind: "codex", isDefault: true, seats: [] }]), "0 of 1 account has a current limit reading.");
  assert.equal(stub.get("limits").hidden, false);
  assert.equal(render({}, []), "");
  assert.equal(stub.get("limits").hidden, true);
});
