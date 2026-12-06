"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { page, APP } = require("./page.cjs");

function setup(response) {
  const stub = page();
  stub.harbor.modelComparison = response;
  stub.get("comparison-range").value = "7";
  vm.runInNewContext(APP, stub.window, { filename: "app.js" });
  return stub;
}

test("comparison displays coverage, missing prices and pagination boundaries", async () => {
  const models = Array.from({ length: 51 }, (_, i) => ({ model: `model-${i}`, cost: i === 0 ? null : 1 }));
  const { get } = setup(async days => { assert.equal(days, 7); return { calls: 3, snapshots: 2, incomplete: 1, models }; });
  await get("comparison-run").listeners.click[0]();
  const [coverage, search, scroll, previous, label, next] = get("comparison-results").children;
  assert.match(coverage.textContent, /3 eligible calls.*2 session snapshots excluded.*1 incomplete rows excluded/);
  const body = scroll.children[0].children[1];
  assert.equal(body.children.length, 50);
  assert.equal(body.children[0].children[1].textContent, "No price");
  assert.equal(previous.disabled, true);
  assert.equal(next.disabled, false);
  next.listeners.click[0]();
  assert.equal(body.children.length, 1);
  assert.equal(body.children[0].children[0].textContent, "model-50");
  assert.equal(label.textContent, "Page 2 of 2");
  assert.equal(next.disabled, true);
  previous.listeners.click[0]();
  assert.equal(label.textContent, "Page 1 of 2");
  assert.equal(previous.disabled, true);
  next.listeners.click[0]();
  search.value = "MODEL-1";
  search.listeners.input[0]();
  assert.equal(label.textContent, "Page 1 of 1");
  assert.equal(body.children.length, 11);
  assert.equal(body.children[0].children[0].textContent, "model-1");
  assert.equal(next.disabled, true);
});

test("comparison disables its button while pending and displays errors", async () => {
  let reject;
  const { get } = setup(() => new Promise((_, fail) => { reject = fail; }));
  const button = get("comparison-run");
  const running = button.listeners.click[0]();
  assert.equal(button.disabled, true);
  assert.match(get("comparison-results").children[0].textContent, /Calculating/);
  reject(new Error("Comparison failed"));
  await running;
  assert.equal(button.disabled, false);
  assert.equal(get("comparison-results").children[0].textContent, "Comparison failed");
});

test("comparison shows exclusions when no rows are eligible", async () => {
  const { get } = setup(async () => ({ calls: 0, snapshots: 3, incomplete: 2, models: [] }));
  await get("comparison-run").listeners.click[0]();
  assert.match(get("comparison-results").children[0].textContent, /0 eligible calls.*3 session snapshots excluded.*2 incomplete rows excluded/);
});

test("settings show pinned models and allow adding, removing and resetting", async () => {
  const stub = setup(async () => ({}));
  const sent = [];
  stub.harbor.setSetting = async (name, value) => { sent.push([name, [...value]]); };
  stub.window.app.state = { settings: { compareModels: ["one"], compareModelOptions: ["one", "two"] } };
  stub.window.app.renderSettings();
  assert.equal(stub.get("compare-model-pins").children[0].children[0].textContent, "one");
  stub.get("compare-model-picker").value = "two";
  stub.get("compare-model-add").listeners.click[0]({ currentTarget: stub.get("compare-model-add") });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent[0], ["compareModels", ["one", "two"]]);
  stub.get("compare-model-pins").children[0].children[1].listeners.click[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent[1], ["compareModels", []]);
  stub.get("compare-model-default").listeners.click[0]({ currentTarget: stub.get("compare-model-default") });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent[2], ["compareModels", []]);
});

test("comparison range choices follow the ledger and preserve the selected range", () => {
  const stub = setup(async () => ({}));
  stub.window.app.state = { comparisonRanges: [1, 7, 30, 90], settings: {} };
  stub.get("comparison-range").value = "7";
  stub.window.app.render();
  assert.deepEqual(stub.get("comparison-range").children.map(option => option.value), ["1", "7", "30", "90"]);
  assert.equal(stub.get("comparison-range").value, "7");
});
