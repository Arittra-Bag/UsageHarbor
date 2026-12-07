"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { page, APP } = require("./page.cjs");

function comparePage(initialPins) {
  const { window, document, get, harbor } = page();
  const list = get("compare-model-pins");
  const replaceChildren = list.replaceChildren;
  const focusable = node => {
    node.focus = () => { if (!node.disabled) document.activeElement = node; };
    node.disabled = false;
    return node;
  };
  list.replaceChildren = (...rows) => {
    if (list.contains(document.activeElement)) document.activeElement = document.body;
    for (const row of rows) focusable(row.children[1]);
    replaceChildren(...rows);
  };
  document.querySelector = selector => {
    const key = /data-key="([^"]+)"/.exec(selector)?.[1];
    return list.children.map(row => row.children[1]).find(button =>
      button.dataset.key === key && (!selector.endsWith(":enabled") || !button.disabled)) ?? null;
  };
  const picker = focusable(get("compare-model-picker"));
  const range = focusable(get("comparison-range"));
  let pins = initialPins;
  let changed;
  harbor.onChange = listener => { changed = listener; };
  window.location.hash = "#compare";
  vm.runInNewContext(APP, window, { filename: "app.js" });
  window.app.state = { settings: { compareModels: pins } };
  window.app.render();
  const reads = [];
  harbor.state = () => new Promise(resolve => reads.push(() => resolve({ settings: { compareModels: pins } })));
  harbor.setSetting = async (name, edit) => {
    assert.equal(name, "compareModels");
    pins = pins.filter(model => model !== edit.remove);
  };
  return { picker, range, document, changed, reads };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test("Remove keeps focus on the next button across a state push that takes over its refresh", async () => {
  const { document, changed, reads } = comparePage(["one", "two", "three"]);
  const removed = document.querySelector('[data-key="compare:two"]');
  removed.focus();
  removed.listeners.click[0]();
  await settle();
  const pushed = changed();
  assert.equal(reads.length, 2);
  reads[0]();
  await settle();
  reads[1]();
  await pushed;
  assert.equal(document.querySelector('[data-key="compare:two"]'), null);
  assert.equal(document.activeElement, document.querySelector('[data-key="compare:three"]'));
});

test("Remove focuses the previous button or picker through a push after its own redraw", async () => {
  const { document, changed, reads, picker } = comparePage(["one", "two"]);
  const remove = async model => {
    const button = document.querySelector(`[data-key="compare:${model}"]`);
    button.focus();
    button.listeners.click[0]();
    await settle();
    reads.shift()();
    await settle();
    const pushed = changed();
    reads.shift()();
    await pushed;
  };
  await remove("two");
  assert.equal(document.activeElement, document.querySelector('[data-key="compare:one"]'));
  await remove("one");
  assert.equal(document.activeElement, picker);
});

test("Remove leaves another control focused when the user moves on during the save", async () => {
  const { document, changed, reads, range } = comparePage(["one", "two"]);
  const button = document.querySelector('[data-key="compare:one"]');
  button.focus();
  button.listeners.click[0]();
  range.focus();
  await settle();
  const pushed = changed();
  reads[0]();
  await settle();
  reads[1]();
  await pushed;
  assert.equal(document.activeElement, range);
});
