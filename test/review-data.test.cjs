"use strict";

// Cases from the final 2.0 review: data correctness and privacy. Every fixture is synthetic.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createHash } = require("node:crypto");
const { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { tmpdir } = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { openLedger } = require("../desktop/ledger.cjs");
const { createPricer } = require("../desktop/pricing.cjs");

const HOUR = 3600000;
const iso = ms => new Date(ms).toISOString();
const hash = id => createHash("sha256").update(id).digest("hex").slice(0, 16);

// Windows cannot delete an open database, so the ledger closes before its folder goes.
function open(t) {
  const folder = mkdtempSync(join(tmpdir(), "harbor-review-"));
  const file = join(folder, "ledger.sqlite");
  const ledger = openLedger(file);
  const db = new DatabaseSync(file);
  t.after(() => { db.close(); ledger.close(); rmSync(folder, { recursive: true, force: true }); });
  return { ledger, db, folder };
}

test("a session total row is priced at the base rate on insert and after a reprice", t => {
  const { ledger, db } = open(t);
  const catalog = { models: { "fixture-tiered": { input: 1, output: 10, tiers: [{ above: 200000, input: 2, output: 15 }] } } };
  ledger.setPricer(createPricer({ catalog }));
  // 40 calls of 75,000 prompt tokens each: no call is near the tier line, but their sum is far above it.
  const row = { source: "droid", at: "2026-11-30T12:00:00.000Z", provider: "fixture", model: "fixture-tiered", input: 3_000_000, cached: 0, output: 100_000 };
  ledger.insert([{ ...row, extId: "session", granularity: "session" }, { ...row, extId: "call" }]);
  const costs = () => db.prepare("SELECT cost FROM calls ORDER BY ext_id DESC").all().map(found => found.cost);
  // One real call that long does pay the long prompt price.
  assert.deepEqual(costs(), [4, 7.5]);
  db.exec("UPDATE calls SET cost = NULL");
  ledger.reprice();
  assert.deepEqual(costs(), [4, 7.5]);
});

const lines = list => list.map(line => JSON.stringify(line) + "\n").join("");
function put(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

test("the raw organization and account ids never reach the ledger file", async t => {
  const { importClaude } = require("../desktop/importers/claude.cjs");
  const { importCodex } = require("../desktop/importers/codex.cjs");
  const { ledger, db, folder } = open(t);
  const home = join(folder, "home");
  const org = "11111111-2222-3333-4444-555555555555";
  const workspace = "fixture-workspace-raw-id";
  put(join(home, ".claude", "projects", "fixture-project", "fixture-session.jsonl"), lines([
    { type: "attachment", attachment: { type: "credential_org", organizationUuid: org }, timestamp: "2026-12-01T09:59:00.000Z", sessionId: "fixture-session" },
    { type: "assistant", timestamp: "2026-12-01T10:00:00.000Z", sessionId: "fixture-session", cwd: "/fixture/app",
      message: { id: "msg_fixture", model: "fixture-model", role: "assistant", usage: { input_tokens: 10, output_tokens: 7 } } }]));
  const usage = { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10, total_tokens: 110 };
  put(join(home, ".codex", "sessions", "2026", "12", "01", "rollout-fixture.jsonl"), lines([
    { timestamp: "2026-12-01T09:00:00.000Z", type: "session_meta", payload: { id: "fixture-codex", cwd: "/fixture/app", creator_account_id: workspace } },
    { timestamp: "2026-12-01T09:01:00.000Z", type: "turn_context", payload: { cwd: "/fixture/app", model: "fixture-gpt" } },
    { timestamp: "2026-12-01T09:02:00.000Z", type: "token_usage_record", payload: { response_id: "resp_fixture", usage, thread_token_usage: usage } }]));
  for (const run of [importClaude, importCodex]) {
    await run({ home, env: {}, platform: process.platform, state: {}, commit: batch => ledger.commitImport(batch) });
  }
  // The same hash the accounts page stores the seat under, so calls, seats and seat limits line up.
  const seat = ledger.upsertSeat({ seat: org, source: "claude" });
  assert.deepEqual(db.prepare("SELECT source, seat FROM calls ORDER BY source").all().map(row => ({ ...row })),
    [{ source: "claude-code", seat }, { source: "codex", seat: hash(workspace) }]);
  assert.equal(seat, hash(org));
  assert.ok(db.prepare("SELECT value FROM states").all().some(row => row.value.includes(seat)));
  for (const table of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
    const stored = JSON.stringify(db.prepare(`SELECT * FROM "${table.name}"`).all());
    for (const raw of [org, workspace]) assert.ok(!stored.includes(raw), `${table.name} holds ${raw}`);
  }
  const bytes = readdirSync(folder).filter(name => name.startsWith("ledger.sqlite")).map(name => readFileSync(join(folder, name)).toString("latin1")).join("");
  for (const raw of [org, workspace]) assert.ok(!bytes.includes(raw));
});

const LABELS = [["claude", "Claude"], ["codex", "Codex"], ["copilot", "Copilot"]];
const window5h = (now, usedPercent) => [{ name: "5 hour", usedPercent, resetsAt: iso(now + HOUR), windowMinutes: 300 }];

test("a reading with a seat and one without are one default account: one row and one alert", t => {
  const { alertsToSend } = require("../desktop/alerts.cjs");
  const { ledger } = open(t);
  const now = Date.now() - 60000;
  // Case A: the Codex log reading names no seat and the Codex check reading does.
  ledger.commitImport({ limits: { codex: { at: iso(now), primary: { used_percent: 82, window_minutes: 300, resets_at: (now + HOUR) / 1000 } } } });
  ledger.setLimit("codex", { at: iso(now + 1000), origin: "codex-check", seat: "acct-raw", windows: window5h(now, 83) });
  const { codex } = ledger.limits(new Date(now + 2000));
  assert.deepEqual(codex.bySeat.map(seat => [seat.seat, seat.origin, seat.windows[0].usedPercent]), [[hash("acct-raw"), "codex-check", 83]]);
  assert.deepEqual(alertsToSend({ codex }, [80, 95], {}, LABELS).send.map(({ source, level }) => [source, level]), [["codex", 80]]);
});

test("an alert sent by 1.x is not sent again once the reading names a seat, and other seats still alert", t => {
  const { alertsToSend } = require("../desktop/alerts.cjs");
  const { ledger } = open(t);
  const now = Date.now() - 60000;
  // Case B: the 1.0.5 statusline reading has no seat, and its alert is saved under the key without one.
  ledger.setLimit("claude", { at: iso(now), windows: window5h(now, 82) });
  const before = alertsToSend(ledger.limits(new Date(now)), [80, 95], {}, LABELS);
  assert.deepEqual(Object.keys(before.alerted), [`claude|5 hour|${now + HOUR}`]);
  ledger.setLimit("claude", { at: iso(now + 1000), seat: "org-home", windows: window5h(now, 84) });
  ledger.setLimit("claude", { at: iso(now + 1000), seat: "org-work", isDefault: false, windows: window5h(now, 96) });
  const { claude } = ledger.limits(new Date(now + 2000));
  assert.deepEqual(claude.bySeat.map(seat => [seat.seat, seat.windows[0].usedPercent]).sort(), [[hash("org-home"), 84], [hash("org-work"), 96]].sort());
  const after = alertsToSend({ claude }, [80, 95], before.alerted, LABELS);
  assert.deepEqual(after.send.map(({ seat, level }) => [seat, level]), [[hash("org-work"), 95]]);
  assert.deepEqual(Object.keys(after.alerted).sort(), [`claude|${hash("org-work")}|5 hour|${now + HOUR}`, `claude|5 hour|${now + HOUR}`].sort());
});

test("a reading dated in the future is stored as read now, so later readings and the history survive", t => {
  const { ledger, db } = open(t);
  const now = Date.now();
  const windows = usedPercent => [{ name: "weekly", usedPercent, resetsAt: iso(now + 48 * HOUR), windowMinutes: 10080 }];
  ledger.setLimit("claude", { at: iso(now - HOUR), seat: "org-home", windows: windows(40) });
  // The clock was set forward once, so the cached reading names a time 40 days ahead.
  ledger.setLimit("claude", { origin: "claude-cache", observedAt: iso(now + 40 * 24 * HOUR), seat: "org-home", windows: windows(99) });
  const stored = JSON.parse(db.prepare("SELECT value FROM seat_limits").get().value);
  assert.ok(stored.at <= iso(Date.now()) && stored.observedAt <= iso(Date.now()));
  ledger.setLimit("claude", { at: iso(Date.now()), seat: "org-home", windows: windows(50) });
  assert.equal(ledger.limits(new Date()).claude.usedPercent, 50);
  assert.deepEqual(db.prepare("SELECT used_percent AS used FROM limit_history ORDER BY at, rowid").all().map(row => row.used), [40, 99, 50]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM limit_history WHERE at > ?").get(iso(Date.now())).n, 0);
});
