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
