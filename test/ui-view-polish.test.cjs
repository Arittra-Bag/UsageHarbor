"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const { openLedger } = require("../desktop/ledger.cjs");
const { page, APP } = require("./page.cjs");

function load() {
  const stub = page();
  vm.runInNewContext(APP, stub.window, { filename: "app.js" });
  return { ...stub, app: stub.window.app };
}

function limitSummary(stub) {
  return stub.get("limit-list").querySelectorAll(".note")
    .find(node => node.textContent.startsWith("Tightest known:")).textContent;
}

test("the Copilot limit summary preserves AI credits capitalization", () => {
  const stub = load();
  stub.app.state = { limits: { copilot: { kind: "actual",
    windows: [{ name: "premium requests", usedPercent: 35, windowMinutes: 43200 }] } } };
  stub.app.render();
  assert.match(limitSummary(stub), /AI credits limit/);
});

test("Claude distinguishes an elapsed projection from one that was never available", t => {
  const ledger = openLedger(":memory:");
  t.after(() => ledger.close());
  ledger.setLimit("claude", { seat: "work", isDefault: false, at: "2026-11-30T12:00:00Z",
    windows: [{ name: "5 hour", usedPercent: 80, windowMinutes: 300, resetsAt: "2026-11-30T15:00:00Z" }] });
  const summaryAt = time => {
    const now = new Date(`2026-11-30T${time}:00Z`);
    const report = ledger.report({ now, windowDetails: true });
    assert.equal(Object.hasOwn(ledger.report({ now }).limits.claude.bySeat[0].windows[0], "projectedRunOutPassed"), false);
    const stub = load();
    stub.app.state = { ...report, firstRun: false };
    stub.app.render();
    return limitSummary(stub);
  };
  assert.match(summaryAt("12:00"), /Runs out/);
  assert.match(summaryAt("12:45"), /80% of limit used at last reading\. Likely at the limit\./);

  ledger.setLimit("claude", { seat: "work", isDefault: false, at: "2026-11-30T12:46:00Z",
    windows: [{ name: "5 hour", usedPercent: 10, windowMinutes: 300, resetsAt: "2026-11-30T15:00:00Z" }] });
  assert.match(summaryAt("12:50"), /Run-out time unavailable\./);
});

test("Plan limits identifies the default Codex check folder when only the plan tier is known", () => {
  const stub = load();
  const windows = [{ name: "5 hour", usedPercent: 75, windowMinutes: 300 }];
  const checked = { seat: "default", kind: "actual", origin: "codex-check", plan: "plus", windows };
  stub.app.state = {
    accounts: [{ kind: "codex", isDefault: true, seats: [{ seat: "default", seatTier: "plus" }] },
      { kind: "codex", label: "Work", seats: [{ seat: "work" }] }],
    limits: { codex: { ...checked, bySeat: [checked] } },
  };
  stub.app.render();
  assert.match(limitSummary(stub), /^Tightest known: Default folder,/);
  assert.equal(stub.get("limit-list").querySelector(".seat").querySelector(".tag").children[0], "Default folder");
});

test("the daily chart aria label uses the same peak date as its readout", () => {
  const stub = load();
  const chart = stub.get("chart");
  const bars = stub.get("bars");
  const attributes = {};
  chart.id = "chart";
  chart.setAttribute = (key, value) => { attributes[key] = value; };
  chart.querySelectorAll = selector => selector === "[data-label]" ? bars.children : [];
  stub.app.state = { series: { unit: "day", buckets: [{ label: "2026-11-24", total: 0.73, bySource: { codex: 0.73 } }] } };
  stub.app.renderChart();
  const date = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }).format(new Date(2026, 10, 24));
  assert.ok(stub.get("chart-readout").textContent.startsWith(date + " · "));
  assert.ok(attributes["aria-label"].includes(`Highest $0.73 at ${date}.`));
});

test("the Activity tool filter is labelled for sessions and keeps the kicker and calendar", () => {
  const html = readFileSync(join(__dirname, "../desktop/index.html"), "utf8");
  assert.equal(/id="session-tool-filter">Tool filter for sessions<\/p>/.test(html), true);
  assert.match(html, /aria-labelledby="session-tool-filter" id="tool-chips"/);
  const stub = load();
  const at = "2026-11-30T12:00:00Z";
  stub.app.state = { sessions: [{ source: "codex", id: "codex", startedAt: at },
    { source: "claude-code", id: "claude", startedAt: at }],
    calendar: [{ day: "2026-11-30", cost: 1, calls: 2 }] };
  stub.app.renderActivity();
  const kicker = stub.get("activity-kicker").textContent;
  const calendar = stub.get("calendar").children.filter(cell => typeof cell.dataset.label === "string").map(cell => cell.dataset.label);
  const chips = stub.get("tool-chips");
  chips.listeners.click[0]({ target: { closest: () => chips.children.find(chip => chip.dataset.tool === "codex") } });
  assert.equal(stub.get("sessions").children.length, 1);
  assert.equal(stub.get("sessions").querySelector("button").dataset.key, "codex:codex");
  assert.equal(stub.get("activity-kicker").textContent, kicker);
  assert.deepEqual(stub.get("calendar").children.filter(cell => typeof cell.dataset.label === "string").map(cell => cell.dataset.label), calendar);
});

test("Top sessions displays the first call time even outside the Activity range", t => {
  const ledger = openLedger(":memory:");
  t.after(() => ledger.close());
  ledger.setPricer(() => ({ cost: 1, saved: null }));
  const now = new Date("2026-12-01T00:05:00Z");
  ledger.setLimit("claude", { at: "2026-11-30T23:00:00Z",
    windows: [{ name: "5 hour", usedPercent: 10, windowMinutes: 300, resetsAt: "2026-12-01T02:00:00Z" }] });
  const first = "2026-11-30T23:15:00.000Z";
  const second = "2026-11-30T23:35:00.000Z";
  const call = { source: "claude-code", project: "gamma", model: "claude-x", input: 1 };
  ledger.insert([{ ...call, at: second, session: "one" }, { ...call, at: first, session: "one", model: "claude-y" },
    { ...call, at: "2026-11-30T23:45:00.000Z", session: "two" }, { ...call, at: second, session: "two" }]);
  const options = { now, days: 1, timeZone: "UTC" };
  const report = ledger.report({ ...options, windowDetails: true });
  assert.deepEqual(report.sessions, []);
  assert.deepEqual(report.windowUse.claude.bySession.map(row => row.firstCallAt).sort(), [first, second]);
  assert.ok(ledger.report(options).windowUse.claude.bySession.every(row => !Object.hasOwn(row, "firstCallAt")));

  const stub = load();
  stub.app.state = report;
  stub.app.render();
  const date = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const subtitles = stub.get("window-sessions").querySelectorAll(".sub").map(node => node.textContent).sort();
  assert.deepEqual(subtitles, [first, second].map(at => `2 calls · ${date.format(new Date(at))}`).sort());
});
