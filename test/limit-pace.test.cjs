"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { even, pool } = require("../desktop/limit-pace.js");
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

test("pool sums actual counts only for complete matching windows", () => {
  const readings = [{ windows: [window(10, 100)] }, { windows: [window(20, 300)] }];
  assert.deepEqual(pool(readings, 2), [{ name: "5 hour", used: 30, entitlement: 400 }]);
  assert.deepEqual(pool(readings, 3), []);
  assert.deepEqual(pool([{ ...readings[0], usedSince: true }, readings[1]], 2), []);
  assert.deepEqual(pool([{ windows: [window(10, 100)] }, { windows: [window()] }], 2), []);
  assert.deepEqual(pool([{ windows: [window(10, 100)] }, { windows: [window(20, 300, "2026-12-06T05:00:00Z")] }], 2), []);
});

test("limit cards retain each account and explain unavailable pooled quotas", () => {
  const stub = page();
  vm.runInNewContext(APP, stub.window);
  const accounts = [{ id: "one", kind: "codex", found: true, isDefault: true, seats: [{ seat: "one" }] }, { id: "two", kind: "codex", found: true, seats: [{ seat: "two" }] }];
  const reading = seat => ({ seat, windows: [window()] });
  stub.window.app.state = { accounts, limits: { codex: { kind: "actual", windows: [window()], bySeat: [reading("one"), reading("two")] } } };
  stub.window.app.render();
  const provider = stub.get("limit-list").children[0];
  assert.equal(provider.children.filter(node => node.className === "seat").length, 2);
  assert.ok(provider.children.some(node => String(node.textContent).includes("Pooled quota unavailable")));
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
  assert.ok(provider.children.some(node => String(node.textContent).includes("Pooled quota unavailable")));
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
