"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdtempSync, rmSync, readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { openLedger } = require("../desktop/ledger.cjs");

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
