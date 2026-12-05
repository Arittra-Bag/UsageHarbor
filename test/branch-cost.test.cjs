"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const vm = require("node:vm");
const { DatabaseSync } = require("node:sqlite");
const { openLedger } = require("../desktop/ledger.cjs");
const { createImporter } = require("../desktop/importers/index.cjs");
const { page, APP } = require("./page.cjs");

const at = "2026-11-30T10:00:00.000Z";

test("existing importer branch fields survive a re-read without changing totals", async t => {
  const home = mkdtempSync(join(tmpdir(), "harbor-branches-"));
  const ledger = openLedger(join(home, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(home, { recursive: true, force: true }); });
  const write = (file, lines) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, lines.map(line => JSON.stringify(line)).join("\n") + "\n");
  };
  write(join(home, ".claude/projects/test/a.jsonl"), [{ type: "assistant", uuid: "a", timestamp: at,
    cwd: "/fixture/app", sessionId: "a", gitBranch: "feature", message: { id: "a", model: "fixture", usage: { input_tokens: 10, output_tokens: 1 } } }]);
  write(join(home, ".openclaude/projects/test/a.jsonl"), [{ type: "assistant", uuid: "d", timestamp: at,
    cwd: "/fixture/app", sessionId: "d", gitBranch: "fork", message: { id: "d", model: "fixture", usage: { input_tokens: 10, output_tokens: 1 } } }]);
  write(join(home, ".codex/sessions/2026/11/30/a.jsonl"), [
    { timestamp: at, type: "session_meta", payload: { id: "b", cwd: "/fixture/app", git: { branch: "main" } } },
    { timestamp: at, type: "turn_context", payload: { cwd: "/fixture/app", model: "fixture" } },
    { timestamp: at, type: "token_usage_record", payload: { response_id: "b", usage: { input_tokens: 10, output_tokens: 1 } } },
  ]);
  write(join(home, ".qwen/projects/test/chats/a.jsonl"), [{ type: "assistant", uuid: "c", sessionId: "c", timestamp: at,
    cwd: "/fixture/app", gitBranch: "feature", model: "fixture", message: { role: "model", parts: [{ text: "fixture" }] }, usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 } }]);
  const rows = [];
  const importer = createImporter({ home, env: {}, commit: async batch => rows.push(...batch.rows) });
  await importer.runOnce();
  assert.deepEqual(rows.map(row => [row.source, row.branch]).sort(), [["claude-code", "feature"], ["codex", "main"], ["openclaude", "fork"], ["qwen", "feature"]]);
  ledger.setPricer(() => ({ cost: 1, saved: 0 }));
  ledger.insert(rows.map(row => ({ ...row, branch: null })));
  const missing = { source: "gemini", extId: "d", at, project: "app", input: 10, knownCost: 1, account: "extra" };
  ledger.insert([missing]);
  const before = ledger.report({ now: new Date("2026-11-30T11:00:00Z"), days: 1, timeZone: "UTC" }).totals.cost;
  ledger.insert(rows);
  ledger.insert(rows);
  const costs = ledger.branchCosts("app", "2026-11-30T00:00:00.000Z", "2026-12-01T00:00:00.000Z").map(row => ({ ...row }));
  assert.deepEqual(costs, [{ branch: "feature", cost: 2, unpriced: 0 }, { branch: null, cost: 1, unpriced: 0 }, { branch: "fork", cost: 1, unpriced: 0 }, { branch: "main", cost: 1, unpriced: 0 }]);
  assert.equal(costs.reduce((sum, row) => sum + row.cost, 0), before);
  assert.equal(ledger.report({ now: new Date("2026-11-30T11:00:00Z"), days: 1, timeZone: "UTC" }).totals.cost, before);
  assert.deepEqual(ledger.branchCosts("other", "2026-11-30T00:00:00.000Z", "2026-12-01T00:00:00.000Z"), []);
});

test("project sheet shows branch costs and missing branch label", async () => {
  const stub = page();
  stub.harbor.projectPlan = async () => ({ branches: [{ branch: "feature", cost: 2, unpriced: 1 }, { branch: null, cost: null, unpriced: 1 }, { branch: "free", cost: 0, unpriced: 0 }] });
  vm.runInNewContext(APP + "\n;globalThis.app.showProject = showProject;", stub.window);
  await stub.window.app.showProject("app");
  const textOf = node => [node.textContent || "", ...(node.children ?? []).map(textOf)].join(" ");
  const text = textOf(stub.get("sheet-body"));
  assert.match(text, /Branch costs/);
  assert.match(text, /feature: \$2\.00/);
  assert.match(text, /feature: \$2\.00 · 1 call has no price/);
  assert.match(text, /No branch: Price unavailable/);
  assert.match(text, /free: \$0\.00/);
});

test("upgrade re-reads branch-bearing logs once and preserves cumulative checkpoints and totals", async t => {
  const home = mkdtempSync(join(tmpdir(), "harbor-branch-upgrade-"));
  const file = join(home, ".codex/sessions/2026/11/30/a.jsonl");
  const path = join(home, "ledger.sqlite");
  mkdirSync(dirname(file), { recursive: true });
  const total = n => ({ input_tokens: n, output_tokens: 0, total_tokens: n });
  writeFileSync(file, [
    { timestamp: at, type: "session_meta", payload: { id: "fixture", cwd: "/fixture/app", git: { branch: "main" } } },
    { timestamp: at, type: "turn_context", payload: { cwd: "/fixture/app", model: "fixture" } },
    { timestamp: at, type: "event_msg", payload: { type: "token_count", info: { total_token_usage: total(10) } } },
    { timestamp: at, type: "event_msg", payload: { type: "token_count", info: { total_token_usage: total(20) } } },
  ].map(line => JSON.stringify(line)).join("\n") + "\n");
  let ledger = openLedger(path);
  t.after(() => { ledger.close(); rmSync(home, { recursive: true, force: true }); });
  ledger.setPricer(() => ({ cost: 1, saved: 0 }));
  const run = async strip => {
    const state = ledger.getStates();
    const importer = createImporter({ home, env: {}, state, commit: async batch => {
      ledger.commitImport({ ...batch, rows: strip ? batch.rows.map(row => ({ ...row, branch: null })) : batch.rows });
      Object.assign(state, batch.states);
    } });
    return importer.runOnce();
  };
  await run(true);
  ledger.commitImport({
    rows: ["claude-code", "qwen", "openclaude"].map(source => ({ source, extId: source, at, project: "other", input: 1 })),
    states: { "crush:/fixture/cumulative.db": { sessions: { fixture: [1, 2] } }, "claude:/fixture/a": { offset: 4, identity: "fixture" },
      "qwen:/fixture/a": { offset: 4, identity: "fixture" }, "openclaude:/fixture/a": { offset: 4, identity: "fixture" } },
  });
  const before = ledger.report({ now: new Date("2026-11-30T11:00:00Z"), days: 1, timeZone: "UTC" }).totals;
  assert.equal(before.cost, 5);
  assert.ok(ledger.getStates()[`codex:${file}`].offset > 0);
  ledger.close();
  const raw = new DatabaseSync(path);
  raw.prepare("DELETE FROM saved WHERE name = 'branch-reread-v1'").run();
  raw.close();
  ledger = openLedger(path);
  ledger.setPricer(() => ({ cost: 1, saved: 0 }));
  for (const key of [`codex:${file}`, "claude:/fixture/a", "qwen:/fixture/a", "openclaude:/fixture/a"]) {
    assert.equal(ledger.getStates()[key], undefined);
  }
  assert.deepEqual(ledger.getStates()["crush:/fixture/cumulative.db"], { sessions: { fixture: [1, 2] } });
  await run(false);
  assert.deepEqual(ledger.branchCosts("app", "2026-11-30T00:00:00.000Z", "2026-12-01T00:00:00.000Z").map(row => ({ ...row })),
    [{ branch: "main", cost: 2, unpriced: 0 }]);
  assert.deepEqual(ledger.report({ now: new Date("2026-11-30T11:00:00Z"), days: 1, timeZone: "UTC" }).totals, before);
  const states = ledger.getStates();
  ledger.close();
  ledger = openLedger(path);
  assert.deepEqual(ledger.getStates(), states);
  await run(false);
  assert.deepEqual(ledger.report({ now: new Date("2026-11-30T11:00:00Z"), days: 1, timeZone: "UTC" }).totals, before);
});

test("branch costs distinguish free, partially priced and entirely unpriced calls", t => {
  const home = mkdtempSync(join(tmpdir(), "harbor-branch-prices-"));
  const ledger = openLedger(join(home, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(home, { recursive: true, force: true }); });
  ledger.insert([
    { source: "gemini", extId: "a", at, project: "app", branch: "mixed", input: 1, knownCost: 2 },
    { source: "gemini", extId: "b", at, project: "app", branch: "mixed", input: 1 },
    { source: "gemini", extId: "c", at, project: "app", branch: "unknown", output: 1 },
    { source: "gemini", extId: "d", at, project: "app", branch: "free", input: 1, knownCost: 0 },
  ]);
  assert.deepEqual(ledger.branchCosts("app", "2026-11-30T00:00:00.000Z", "2026-12-01T00:00:00.000Z").map(row => ({ ...row })), [
    { branch: "mixed", cost: 2, unpriced: 1 }, { branch: "free", cost: 0, unpriced: 0 }, { branch: "unknown", cost: null, unpriced: 1 },
  ]);
});
