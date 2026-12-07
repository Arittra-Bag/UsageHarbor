"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { page, APP } = require("./page.cjs");

test("the catalog filters by model and provider and requires an explicit choice even for one match", async () => {
  const { window, get, harbor } = page();
  const settings = {
    compareModels: ["pinned"],
    compareModelOptions: ["codex-one", "gpt-two", "claude-three", "luna", "pinned"],
    compareModelProviders: { "codex-one": "openai", "gpt-two": "openai", "claude-three": "anthropic", pinned: "openai" },
  };
  const sent = [];
  harbor.setSetting = async (name, edit) => {
    sent.push([name, { ...edit }]);
    settings.compareModels.push(edit.add);
  };
  harbor.state = async () => ({ settings });
  vm.runInNewContext(APP, window);
  window.app.state = { settings };
  window.app.render();

  const add = get("compare-model-add");
  const picker = get("compare-model-picker");
  const search = get("compare-model-search");
  const models = () => picker.children.slice(1).flatMap(group => group.children.map(option => option.value));
  const filter = value => { search.value = value; search.listeners.input[0](); };
  const choose = value => { picker.value = value; picker.listeners.change[0](); };
  const submit = () => add.listeners.click[0]({ currentTarget: add });

  assert.equal(picker.children[0].textContent, "Choose a model");
  assert.equal(picker.value, "");
  assert.equal(add.disabled, true);
  submit();
  assert.deepEqual(sent, []);
  filter("  OPENAI codex  ");
  assert.deepEqual(models(), ["codex-one"]);
  assert.equal(add.disabled, true);
  choose("codex-one");
  assert.equal(add.disabled, false);
  window.app.render();
  assert.equal(picker.value, "codex-one");
  filter("codex");
  assert.equal(add.disabled, true);
  filter("none");
  assert.equal(picker.children[0].textContent, "No matching models");
  assert.equal(add.disabled, true);
  filter("your own prices");
  assert.deepEqual(models(), ["luna"]);
  filter("openai");
  assert.deepEqual(models(), ["codex-one", "gpt-two"]);
  choose("gpt-two");
  submit();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [["compareModels", { add: "gpt-two" }]]);
  assert.equal(picker.value, "");
  assert.equal(add.disabled, true);
  assert.deepEqual(models(), ["codex-one"]);
});
