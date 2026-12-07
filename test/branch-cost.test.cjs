"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const vm = require("node:vm");
const { openLedger } = require("../desktop/ledger.cjs");
const { createImporter } = require("../desktop/importers/index.cjs");
const { page, APP } = require("./page.cjs");

const at = "2026-11-30T10:00:00.000Z";

test("existing importer branch fields fill missing metadata without changing totals", async t => {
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
  stub.harbor.projectPlan = async () => ({ pick: { title: "Suggested", lines: ["Use this plan."] }, branches: [{ branch: "feature", cost: 2, unpriced: 1 }, { branch: null, cost: null, unpriced: 1 }, { branch: "free", cost: 0, unpriced: 0 }] });
  vm.runInNewContext(APP + "\n;globalThis.app.showProject = showProject;", stub.window);
  await stub.window.app.showProject("app");
  const textOf = node => [node.textContent || "", ...(node.children ?? []).map(textOf)].join(" ");
  const cards = stub.get("sheet-body").children;
  assert.equal(cards.filter(card => card.className === "plan-card").length, 6);
  assert.equal(cards.filter(card => card.className === "branch-cost-card").length, 1);
  const text = textOf(stub.get("sheet-body"));
  assert.match(text, /Branch costs/);
  assert.match(text, /feature: \$2\.00/);
  assert.match(text, /feature: \$2\.00 · 1 call has no price/);
  assert.match(text, /No branch: Price unavailable/);
  assert.match(text, /free: \$0\.00/);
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

test("long branch lists group the remainder without losing costs or unpriced calls", t => {
  const home = mkdtempSync(join(tmpdir(), "harbor-branch-cap-"));
  const ledger = openLedger(join(home, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(home, { recursive: true, force: true }); });
  ledger.insert(Array.from({ length: 8 }, (_, i) => ({ source: "gemini", extId: String(i), at, project: "app",
    branch: `branch-${i}`, input: 1, ...(i < 7 ? { knownCost: 8 - i } : {}) })));
  const rows = ledger.branchCosts("app", "2026-11-30T00:00:00.000Z", "2026-12-01T00:00:00.000Z").map(row => ({ ...row }));
  assert.equal(rows.length, 7);
  assert.deepEqual(rows.slice(0, 6).map(row => row.branch), Array.from({ length: 6 }, (_, i) => `branch-${i}`));
  assert.deepEqual(rows[6], { branch: "Other", grouped: true, cost: 2, unpriced: 1 });
  assert.equal(rows.reduce((sum, row) => sum + (row.cost ?? 0), 0), 35);
  ledger.insert(Array.from({ length: 8 }, (_, i) => ({ source: "gemini", extId: `unknown-${i}`, at, project: "unknown",
    branch: `branch-${i}`, input: 1 })));
  const unknown = ledger.branchCosts("unknown", "2026-11-30T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
  assert.deepEqual({ ...unknown[6] }, { branch: "Other", grouped: true, cost: null, unpriced: 2 });
  ledger.insert(Array.from({ length: 7 }, (_, i) => ({ source: "gemini", extId: `small-${i}`, at, project: "small",
    branch: `branch-${i}`, input: 1, knownCost: 1 })));
  assert.deepEqual({ ...ledger.branchCosts("small", "2026-11-30T00:00:00.000Z", "2026-12-01T00:00:00.000Z")[6] },
    { branch: "Other", grouped: true, cost: 1, unpriced: 0 });
});

test("a branch named Other stays distinct from the grouped remainder", async t => {
  const home = mkdtempSync(join(tmpdir(), "harbor-branch-other-"));
  const ledger = openLedger(join(home, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(home, { recursive: true, force: true }); });
  ledger.insert(Array.from({ length: 8 }, (_, i) => ({ source: "gemini", extId: `row-${i}`, at, project: "app",
    branch: i === 0 ? "Other" : `branch-${i}`, input: 1, knownCost: 8 - i })));
  const branches = ledger.branchCosts("app", "2026-11-30T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
  assert.equal(branches[0].branch, "Other");
  assert.equal(branches[0].grouped, undefined);
  assert.equal(branches[6].grouped, true);
  const stub = page();
  stub.harbor.projectPlan = async () => ({ branches });
  vm.runInNewContext(APP + "\n;globalThis.app.showProject = showProject;", stub.window);
  await stub.window.app.showProject("app");
  const textOf = node => [node.textContent || "", ...(node.children ?? []).map(textOf)].join(" ");
  const text = textOf(stub.get("sheet-body"));
  assert.match(text, /Other: \$8\.00/);
  assert.match(text, /Other branches \(grouped\): \$3\.00/);
});

test("project branch costs expand and collapse without losing the grouped totals", async t => {
  const home = mkdtempSync(join(tmpdir(), "harbor-branch-expand-"));
  const ledger = openLedger(join(home, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(home, { recursive: true, force: true }); });
  ledger.insert(Array.from({ length: 8 }, (_, i) => ({ source: "gemini", extId: `expand-${i}`, at, project: "app",
    branch: i === 0 ? "Other" : `branch-${i}`, input: 1, ...(i < 7 ? { knownCost: 8 - i } : {}) })));
  const rows = ledger.branchCosts("app", "2026-11-30T00:00:00.000Z", "2026-12-01T00:00:00.000Z", true);
  assert.equal(rows.length, 8);
  const stub = page();
  const createElement = stub.document.createElement;
  stub.document.createElement = tag => {
    const node = createElement(tag);
    node.attributes = {};
    node.setAttribute = (name, value) => { node.attributes[name] = value; };
    return node;
  };
  stub.harbor.projectPlan = async () => ({ branches: rows });
  vm.runInNewContext(APP + "\n;globalThis.app.showProject = showProject;", stub.window);
  await stub.window.app.showProject("app");
  const card = stub.get("sheet-body").children.find(node => node.className === "branch-cost-card");
  const textOf = node => [node.textContent || "", ...(node.children ?? []).map(textOf)].join(" ");
  assert.match(textOf(card), /Other: \$8\.00/);
  assert.match(textOf(card), /Other branches \(grouped\): \$2\.00 · 1 call has no price/);
  assert.doesNotMatch(textOf(card), /branch-6:/);
  const button = card.children.find(node => node.className === "show-all");
  assert.equal(button.textContent, "Show all 8 branches");
  assert.equal(button.type, "button");
  assert.equal(button.attributes["aria-expanded"], "false");
  button.listeners.click[0]();
  assert.match(textOf(card), /branch-6: \$2\.00/);
  assert.match(textOf(card), /branch-7: Price unavailable/);
  assert.doesNotMatch(textOf(card), /Other branches \(grouped\)/);
  assert.equal(button.textContent, "Show fewer");
  assert.equal(button.attributes["aria-expanded"], "true");
  button.listeners.click[0]();
  assert.match(textOf(card), /Other branches \(grouped\): \$2\.00/);
  assert.doesNotMatch(textOf(card), /branch-6:/);
  assert.equal(button.attributes["aria-expanded"], "false");
});

test("seven branches group the last row until Show all is used", async () => {
  const stub = page();
  const rows = Array.from({ length: 7 }, (_, i) => ({ branch: i === 6 ? "Other" : `branch-${i}`, cost: 7 - i, unpriced: 0 }));
  stub.harbor.projectPlan = async () => ({ branches: rows });
  vm.runInNewContext(APP + "\n;globalThis.app.showProject = showProject;", stub.window);
  await stub.window.app.showProject("app");
  const card = stub.get("sheet-body").children.find(node => node.className === "branch-cost-card");
  const textOf = node => [node.textContent || "", ...(node.children ?? []).map(textOf)].join(" ");
  assert.match(textOf(card), /Other branches \(grouped\): \$1\.00/);
  const button = card.children.find(node => node.className === "show-all");
  assert.equal(button.textContent, "Show all 7 branches");
  button.listeners.click[0]();
  assert.match(textOf(card), /Other: \$1\.00/);
  assert.doesNotMatch(textOf(card), /Other branches \(grouped\)/);
  button.listeners.click[0]();
  assert.match(textOf(card), /Other branches \(grouped\): \$1\.00/);
});
