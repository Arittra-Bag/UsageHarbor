"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const vm = require("node:vm");
const { openLedger } = require("../desktop/ledger.cjs");
const { createPricer } = require("../desktop/pricing.cjs");
const { page, APP } = require("./page.cjs");

test("logged usage uses catalog pricing even when the provider supplies its own charge", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "harbor-provider-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  ledger.setPricer(createPricer());
  const row = { source: "copilot", extId: "fixture-1", at: "2026-11-30T12:00:00Z", model: "gpt-4o-mini", input: 1000000, output: 1000000, knownCost: 8 };
  ledger.insert([row, row]);
  const usage = () => ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).providerUsage.copilot;
  assert.deepEqual(usage(), { tokens: 2000000, cost: 0.75, entries: 1 });
  ledger.insert([{ ...row, extId: "fixture-2", model: "fixture-unknown", knownCost: null }]);
  assert.deepEqual(usage(), { tokens: 4000000, cost: null, entries: 2 });
  ledger.insert([{ ...row, extId: "fixture-3", input: null }]);
  assert.deepEqual(usage(), { tokens: null, cost: null, entries: 3 });
  ledger.insert([{ ...row, source: "codex", extId: null, knownCost: null }]);
  const ambiguous = ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).providerUsage.codex;
  assert.deepEqual(ambiguous, { tokens: null, cost: null, entries: 1 });
});

test("provider summary names the tightest account and never pools percentages", () => {
  const stub = page();
  vm.runInNewContext(APP, stub.window);
  const accounts = [{ id: "one", label: "One", kind: "codex", found: true, isDefault: true, seats: [{ seat: "one" }] },
    { id: "two", label: "Two", kind: "codex", found: true, seats: [{ seat: "two" }] }];
  const reading = (seat, usedPercent) => ({ seat, windows: [{ name: "5 hour", usedPercent, resetsAt: new Date(Date.now() + 7200000).toISOString(), runOutAt: new Date(Date.now() + 3600000).toISOString() }] });
  stub.window.app.state = { accounts, providerUsage: { codex: { tokens: 1200, cost: 1.25 } }, plans: { openai: { monthly: 20 } }, planAccounts: [{ provider: "openai", seat: "one", monthly: 10 }, { provider: "openai", seat: "two", monthly: 10 }],
    limits: { codex: { kind: "actual", windows: [], bySeat: [reading("one", 10), reading("two", 70)] } } };
  stub.window.app.render();
  const provider = stub.get("limit-list").children[0];
  const labels = provider.children.map(node => String(node.textContent));
  assert.ok(labels.some(label => /Tightest known: Two.*70% of limit used.*Runs out/.test(label)));
  assert.ok(labels.some(label => /Logged tokens.*1,200.*API-equivalent cost.*\$1.25.*Plan spend.*\$20.00\/month/.test(label)));
  assert.ok(!labels.some(label => /pooled.*%|%.*pooled/i.test(label)));
  const textNodes = node => typeof node === "string" ? [node] : [node.textContent, ...node.children.flatMap(textNodes)];
  assert.equal(textNodes(provider).filter(text => typeof text === "string" && text.includes("70% used")).length, 1);
  assert.equal(provider.children.filter(node => node.className === "seat").length, 2);
  stub.window.app.state = { accounts, plans: { openai: { monthly: 20 } }, planAccounts: [{ provider: "openai", seat: "one", monthly: 10 }],
    limits: { codex: { kind: "actual", windows: [], bySeat: [reading("one", 10), reading("two", 70)] } } };
  stub.window.app.render();
  const incomplete = stub.get("limit-list").children[0].children.map(node => String(node.textContent));
  assert.ok(incomplete.some(label => /Plan spend: not set or account prices incomplete/.test(label)));
});


test("a relay replacement or a reading without any usage makes totals unavailable", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "harbor-provider-relay-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  ledger.setPricer(createPricer());
  const row = { source: "claude-code", provider: "anthropic", extId: "fixture-replaced", at: "2026-11-30T12:00:00Z", model: "gpt-4o-mini", input: 100, output: 20 };
  const report = () => ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).providerUsage;
  ledger.insert([row, { ...row, extId: "fixture-kept" }]);
  ledger.insert([{ ...row, source: "codex", extId: "fixture-empty", input: null, output: null }]);
  assert.equal(report()["claude-code"].tokens, 240);
  assert.deepEqual(report().codex, { tokens: null, cost: null, entries: 1 });
  ledger.insert([{ ...row, source: "relay" }]);
  assert.deepEqual(report()["claude-code"], { tokens: null, cost: null, entries: 1 });
});

test("a Copilot session rollup cannot be priced as one model", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "harbor-provider-session-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  ledger.setPricer(createPricer());
  ledger.insert([{ source: "copilot", extId: "fixture-session", at: "2026-11-30T12:00:00Z", model: "gpt-4o-mini", input: 100, output: 20, granularity: "session" }]);
  const item = ledger.report({ now: new Date("2026-11-30T13:00:00Z"), days: 1, timeZone: "UTC" }).providerUsage.copilot;
  assert.deepEqual(item, { tokens: 120, cost: null, entries: 1 });
});

test("an unseen second seat cannot be hidden by a single limit card", () => {
  const stub = page();
  vm.runInNewContext(APP, stub.window);
  const accounts = [{ id: "one", kind: "codex", found: true, isDefault: true, seats: [{ seat: "one" }, { seat: "two" }] }];
  const reading = { seat: "one", windows: [{ name: "5 hour", usedPercent: 10 }] };
  stub.window.app.state = { accounts, plans: { openai: { monthly: 20 } }, planAccounts: [{ provider: "openai", seat: "one", monthly: 10 }],
    limits: { codex: { kind: "actual", seat: "one", windows: reading.windows, bySeat: [reading] } } };
  stub.window.app.render();
  const labels = stub.get("limit-list").children[0].children.map(node => String(node.textContent));
  assert.ok(labels.some(label => /Plan spend: not set or account prices incomplete/.test(label)));
  assert.ok(labels.some(label => /Some accounts have no limit reading/.test(label)));
});


test("an unseated price for an old folder cannot stand for the current account", () => {
  const stub = page();
  vm.runInNewContext(APP, stub.window);
  const accounts = [{ id: "current", label: "Current", kind: "codex", found: true, isDefault: true, seats: [{ seat: "current" }] }];
  const reading = { seat: "current", windows: [{ name: "5 hour", usedPercent: 10 }] };
  const planAccounts = [{ provider: "openai", key: "openai:account:old", seat: null, monthly: 10 }];
  stub.window.app.state = { accounts, planAccounts, plans: { openai: { monthly: 20 } }, limits: { codex: { kind: "actual", seat: "current", windows: reading.windows, bySeat: [reading] } } };
  stub.window.app.render();
  let labels = stub.get("limit-list").children[0].children.map(node => String(node.textContent));
  assert.ok(labels.some(label => /Plan spend: not set or account prices incomplete/.test(label)));
  planAccounts[0].monthly = null;
  stub.window.app.render();
  labels = stub.get("limit-list").children[0].children.map(node => String(node.textContent));
  assert.ok(labels.some(label => /Plan spend: not set or account prices incomplete/.test(label)));
  planAccounts[0] = { provider: "openai", seat: "current", monthly: 10 };
  stub.window.app.render();
  labels = stub.get("limit-list").children[0].children.map(node => String(node.textContent));
  assert.ok(labels.some(label => /Plan spend: \$10\.00\/month/.test(label)));
});
