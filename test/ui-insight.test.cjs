"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdtempSync, rmSync, readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { openLedger } = require("../desktop/ledger.cjs");
const { createPricer } = require("../desktop/pricing.cjs");
const vm = require("node:vm");
const { page, APP } = require("./page.cjs");
// app.js run against the stand-in page, so a test drives the code the window runs.
const load = () => { const stub = page(); vm.runInNewContext(APP, stub.window, { filename: "app.js" }); return { ...stub, app: stub.window.app }; };

const HOUR = 3600000;
const pricer = row => ({ cost: (row.input + (row.output ?? 0)) / 1e6, saved: null });
const row = fields => ({ source: "claude-code", extId: null, at: "2026-11-30T12:00:00.000Z", provider: "anthropic", model: "claude-x",
  client: "Claude Code", endpoint: "claude-code", status: 200, input: 1_000_000, cached: 0, output: 0, ...fields });

test("sessions and window rows name the app that started them, and the report splits spend by app", t => {
  const folder = mkdtempSync(join(tmpdir(), "usage-harbor-via-"));
  const ledger = openLedger(join(folder, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(folder, { recursive: true, force: true }); });
  ledger.setPricer(pricer);
  const now = Date.parse("2026-11-30T12:30:00.000Z");
  ledger.setLimit("claude", { at: new Date(now).toISOString(), windows: [{ name: "5 hour", usedPercent: 50,
    resetsAt: new Date(now + 3 * HOUR).toISOString(), windowMinutes: 300 }] });
  ledger.insert([row({ extId: "a", session: "s1", via: "vscode" }), row({ extId: "b", session: "s1", via: "vscode", input: 2_000_000 }),
    row({ extId: "c", session: "s2", via: "cli" }), row({ extId: "d", session: "s3" }),
    row({ extId: "e", session: "s4", via: "t3-code", input: 4_000_000, granularity: "session" })]);
  const report = ledger.report({ now: new Date(now), days: 1, timeZone: "UTC" });
  assert.deepEqual(report.sessions.map(s => [s.id, s.via]), [["s4", "t3-code"], ["s1", "vscode"], ["s2", "cli"], ["s3", null]]);
  assert.deepEqual(report.byVia, [{ via: "t3-code", cost: 4, calls: 0 }, { via: "vscode", cost: 3, calls: 2 }, { via: "cli", cost: 1, calls: 1 }]);
  assert.deepEqual(report.windowUse.claude.bySession.map(s => [s.session, s.via]), [["s4", "t3-code"], ["s1", "vscode"], ["s2", "cli"], ["s3", null]]);
});

test("the icon list in app.js matches the icon files", () => {
  const app = readFileSync(join(__dirname, "../desktop/app.js"), "utf8");
  const listed = JSON.parse(app.match(/const ICONS = new Set\((\[[^\]]*\])\)/)[1]);
  const files = readdirSync(join(__dirname, "../desktop/icons")).filter(name => name.endsWith(".svg")).map(name => name.slice(0, -4));
  assert.deepEqual([...listed].sort(), files.sort());
});

test("calls on a no-cost model are said to cost nothing, and only calls without a price to have none", t => {
  const folder = mkdtempSync(join(tmpdir(), "usage-harbor-free-"));
  const ledger = openLedger(join(folder, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(folder, { recursive: true, force: true }); });
  // The real pricer: a model named free costs nothing, and one no price list knows has no price.
  ledger.setPricer(createPricer());
  const now = new Date();
  const texts = () => {
    const { app, get } = load();
    app.state = ledger.report({ now, days: 7, timeZone: "UTC" });
    app.renderChart();
    app.renderActivity();
    return [get("chart-empty").textContent, get("calendar-note").textContent];
  };
  ledger.insert([row({ extId: "free", model: "deepseek-v4-flash-free", at: new Date(now - HOUR).toISOString() })]);
  assert.deepEqual(texts(), ["1 call in this range cost nothing, so there is no cost to chart.", "Calls on 1 day cost nothing, so the calendar has no cost to shade."]);
  ledger.insert([row({ extId: "none", model: "no-such-model-x1", at: new Date(now - HOUR).toISOString() })]);
  assert.deepEqual(texts(), ["1 call in this range has no price yet, so there is no cost to chart. By model names each model without a price.",
    "Calls on 1 day, with no price yet, so the calendar has no cost to shade."]);
});

test("the legend sums every client of a tool and every relay app, hours read in the page's clock, and each tool with sessions has a chip", t => {
  const folder = mkdtempSync(join(tmpdir(), "usage-harbor-legend-"));
  const ledger = openLedger(join(folder, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(folder, { recursive: true, force: true }); });
  ledger.setPricer(pricer);
  const now = new Date();
  const at = new Date(now - 60000).toISOString();
  // Cline and Roo Code share the cline source, and each relay app is its own client.
  ledger.insert([row({ extId: "a", at, session: "s1" }), row({ extId: "b", at, source: "cline", client: "Cline", session: "s2" }),
    row({ extId: "c", at, source: "cline", client: "Roo Code", input: 2_000_000, session: "s3" }),
    row({ extId: "d", at, source: "relay", client: "nightly", input: 4_000_000 }), row({ extId: "e", at, source: "relay", client: "batch-bot", input: 8_000_000 })]);
  const { app, get } = load();
  const report = ledger.report({ now, days: 1 });
  app.state = report;
  app.renderChart();
  const legend = get("legend").children.map(item => [item.children[2], item.children[3].textContent]);
  assert.deepEqual(legend, [["Claude Code", "$1.00"], ["Cline, Roo Code, Kilo Code", "$3.00"], ["API via relay", "$12.00"]]);
  const hour = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const buckets = report.series.buckets;
  assert.equal(get("axis").children[0].textContent, hour.format(new Date(buckets[0].start)));
  app.renderActivity();
  assert.deepEqual(get("tool-chips").children.map(chip => chip.dataset.tool), ["", "claude-code", "cline"]);
});
