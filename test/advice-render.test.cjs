"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { page, APP } = require("./page.cjs");

test("advice cards retain cost labels, text safety and session actions", () => {
  const stub = page();
  vm.runInNewContext(APP + "\n;globalThis.app.card = logAdviceCard; globalThis.app.onSession = fn => { showSession = fn; };", stub.window);
  let opened;
  stub.window.app.onSession(session => { opened = session; });
  const session = { id: "fixture", source: "tool", folder: "<fixture>" };
  const make = (cost, unpriced) => stub.window.app.card({ kind: "tiny-output", count: 1, cost, unpriced, sessions: [session], thresholds: { output: 32, inputPrice: 5 } });
  const unavailable = make(null, true);
  assert.equal(unavailable.children[2].textContent, "Cost unavailable.");
  assert.equal(make(1, false).children[2].textContent, "Cost: $1.00.");
  assert.equal(make(1, true).children[2].textContent, "Known cost: $1.00 (some call costs unavailable).");
  const button = unavailable.children[3].children[0];
  assert.equal(button.textContent, "Session 1 · <fixture>");
  assert.equal(button.children.length, 0);
  button.listeners.click[0]();
  assert.equal(opened, session);
});


test("advice choice and default button send their named values", () => {
  const stub = page();
  const calls = [];
  stub.harbor.setSetting = (name, value) => { calls.push([name, value]); return Promise.resolve(); };
  vm.runInNewContext(APP, stub.window);
  stub.get("advice-level").listeners.change[0]({ target: { value: "more" } });
  stub.get("advice-default").listeners.click[0]({ currentTarget: stub.get("advice-default") });
  assert.deepEqual(calls, [["adviceLevel", "more"], ["adviceLevel", "balanced"]]);
});

test("advice cards explain the actual thresholds", () => {
  const stub = page();
  vm.runInNewContext(APP + "\n;globalThis.app.card = logAdviceCard;", stub.window);
  const base = { count: 1, cost: 0, sessions: [] };
  const tiny = stub.window.app.card({ ...base, kind: "tiny-output", thresholds: { output: 64, inputPrice: 2.5 } });
  assert.match(tiny.children[1].textContent, /1 to 64 tokens.*\$2\.50 per million/);
  const cache = stub.window.app.card({ ...base, kind: "low-cache", thresholds: { reuse: 0.35, minimums: [1024, 2048] } });
  assert.match(cache.children[1].textContent, /1,024.*2,048.*35%/);
});
