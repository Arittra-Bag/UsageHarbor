"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { importCopilot } = require("../desktop/importers/copilot.cjs");
const { openLedger } = require("../desktop/ledger.cjs");
const { readClaudeCache } = require("../desktop/claude-cache.cjs");
const { even, tightest, monthly } = require("../desktop/limit-pace.js");
const { page, APP } = require("./page.cjs");

const end = "2026-12-05T05:00:00Z";
const start = Date.parse("2026-12-05T00:00:00Z");
const window = (used, entitlement, resetsAt = end) => ({ name: "5 hour", usedPercent: 20, windowMinutes: 300, resetsAt, used, entitlement });

test("even pace starts at zero and disappears after reset or without a duration", () => {
  assert.equal(even(window(), start), 0);
  assert.equal(even(window(), start + 2.5 * 3600000), 50);
  assert.equal(even(window(), Date.parse(end)), null);
  assert.equal(even({ resetsAt: end }, start), null);
});

test("the tightest known window is an individual reading", () => {
  const readings = [{ seat: "one", windows: [{ ...window(), usedPercent: 20 }] },
    { seat: "two", windows: [{ ...window(), usedPercent: 70 }] }];
  assert.equal(tightest(readings).reading.seat, "two");
  assert.equal(tightest(readings).window.usedPercent, 70);
  assert.equal(tightest([{ windows: [{ unlimited: true }] }]), null);
  assert.equal(monthly(20, [{ seat: "one", monthly: 30 }, { seat: "two", monthly: null }]), 50);
  assert.equal(monthly(null, [{ seat: "one", monthly: 30 }, { seat: "two", monthly: null }]), null);
  assert.equal(monthly(20, [{ seat: null, monthly: 30 }, { seat: "two", monthly: 20 }]), null);
  assert.equal(monthly(20, [{ seat: "one", monthly: null }, { seat: "two", monthly: null }]), null);
});

test("limit cards retain each account and identify the tightest reading", () => {
  const stub = page();
  vm.runInNewContext(APP, stub.window);
  const accounts = [{ id: "one", kind: "codex", found: true, isDefault: true, seats: [{ seat: "one" }] }, { id: "two", kind: "codex", found: true, seats: [{ seat: "two" }] }];
  const reading = seat => ({ seat, windows: [window()] });
  stub.window.app.state = { accounts, limits: { codex: { kind: "actual", windows: [window()], bySeat: [reading("one"), reading("two")] } } };
  stub.window.app.render();
  const provider = stub.get("limit-list").children[0];
  assert.equal(provider.children.filter(node => node.className === "seat").length, 2);
  assert.ok(provider.children.some(node => String(node.textContent).includes("Tightest known")));
});


test("a missing account reading is disclosed without hiding the available card", () => {
  const stub = page();
  vm.runInNewContext(APP, stub.window);
  const accounts = [{ id: "one", kind: "codex", found: true, isDefault: true, seats: [{ seat: "one" }] }, { id: "two", kind: "codex", found: true, seats: [{ seat: "two" }] }];
  const reading = { seat: "one", windows: [window()] };
  stub.window.app.state = { accounts, limits: { codex: { kind: "actual", windows: reading.windows, bySeat: [reading] } } };
  stub.window.app.render();
  const provider = stub.get("limit-list").children[0];
  assert.equal(provider.children.filter(node => node.className === "seat").length, 1);
  assert.ok(provider.children.some(node => String(node.textContent).includes("Tightest known")));
  assert.ok(provider.children.some(node => String(node.textContent).includes("Some accounts have no current limit reading.")));
});


test("a current limit bar shows its even pace and a reset bar omits it", () => {
  const stub = page();
  vm.runInNewContext(APP + "\n;globalThis.drawLimit = limitWindow;", stub.window);
  const current = { ...window(), resetsAt: new Date(Date.now() + 150 * 60000).toISOString() };
  const box = stub.window.drawLimit(current, "Provider", "test");
  assert.ok(box.children[1].children.some(node => node.className === "pace-mark"));
  assert.match(box.children[2].textContent, /Even pace: 50%/);
  const expired = stub.window.drawLimit({ ...current, resetsAt: new Date(Date.now() - 1000).toISOString() }, "Provider", "test");
  assert.ok(!expired.children[1].children.some(node => node.className === "pace-mark"));
  assert.doesNotMatch(expired.children[2].textContent, /Even pace/);
});


test("the real quota importer and ledger derive a monthly pace across a reset", async t => {
  const folder = fs.mkdtempSync(join(tmpdir(), "harbor-pace-"));
  const ledger = openLedger(join(folder, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(folder, { recursive: true, force: true }); });
  const home = join(folder, "home"), other = join(folder, "other");
  function session(root, at, resetsAt, used) {
    const dir = join(root, ".copilot", "session-state", "fixture");
    fs.mkdirSync(dir, { recursive: true });
    const event = { type: "model.model_call_success", id: "fixture", timestamp: at,
      data: { quotaSnapshots: { premium_interactions: { usedRequests: used, entitlementRequests: 300, resetDate: resetsAt } } } };
    fs.writeFileSync(join(dir, "events.jsonl"), JSON.stringify(event) + "\n");
  }
  session(home, "2026-11-16T00:00:00Z", "2026-12-01T00:00:00Z", 75);
  session(other, "2026-11-16T00:00:00Z", "2026-12-01T00:00:00Z", 150);
  async function ingest() {
    await importCopilot({ home, env: {}, platform: "darwin", state: {}, extra: [{ source: "copilot", path: other, label: "Other" }],
      onProgress() {}, commit: async batch => ledger.commitImport(batch) });
  }
  await ingest();
  let limit = ledger.limits(new Date("2026-11-16T00:00:00Z")).copilot;
  assert.equal(limit.bySeat.length, 1);
  assert.equal(limit.windows[0].used, 75);
  assert.equal(limit.windows[0].entitlement, 300);
  assert.equal(limit.windows[0].windowMinutes, 30 * 24 * 60);
  assert.equal(even(limit.windows[0], Date.parse("2026-11-16T00:00:00Z")), 50);
  assert.equal(even(limit.windows[0], Date.parse("2026-12-01T00:00:00Z")), null);
  session(home, "2026-12-01T00:00:00Z", "2027-01-01T00:00:00Z", 0);
  await ingest();
  limit = ledger.limits(new Date("2026-12-01T00:00:00Z")).copilot;
  assert.equal(limit.windows[0].windowMinutes, 31 * 24 * 60);
  assert.equal(even(limit.windows[0], Date.parse("2026-12-01T00:00:00Z")), 0);
});

test("snapshot summaries do not project a run-out time", () => {
  const stub = page();
  vm.runInNewContext(APP, stub.window);
  const accounts = [{ id: "one", kind: "codex", found: true, isDefault: true, seats: [{ seat: "one" }] }, { id: "two", kind: "codex", found: true, seats: [{ seat: "two" }] }];
  const readings = [{ seat: "one", usedSince: true, windows: [{ ...window(), usedPercent: 90, runOutAt: end }] },
    { seat: "two", windows: [{ ...window(), usedPercent: 20 }] }];
  stub.window.app.state = { accounts, limits: { codex: { kind: "actual", windows: readings[0].windows, bySeat: readings } } };
  stub.window.app.render();
  const summary = stub.get("limit-list").children[0].children.find(node => String(node.textContent).includes("Tightest known"));
  assert.match(summary.textContent, /90% of limit used at last reading.*Run-out time unavailable/);
  assert.doesNotMatch(summary.textContent, /pooled/i);
});

test("actual cache readings do not supply capacities for an account pool", t => {
  const folder = fs.mkdtempSync(join(tmpdir(), "harbor-pace-cache-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const readings = [20, 60].map((used, index) => {
    const file = join(folder, `fixture-${index}.json`);
    fs.writeFileSync(file, JSON.stringify({ cachedUsageUtilization: { fetchedAtMs: start,
      utilization: { five_hour: { utilization: used, resets_at: end } } } }));
    return readClaudeCache(file);
  });
  assert.deepEqual(readings.map(reading => reading.windows[0].usedPercent), [20, 60]);
  assert.ok(readings.every(reading => reading.windows[0].entitlement === undefined));
});
