"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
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
  const [coverage, search, scroll, none, pager] = get("comparison-results").children;
  const [previous, label, next] = pager.children;
  assert.match(coverage.textContent, /3 eligible calls.*2 session snapshots excluded.*1 incomplete rows excluded/);
  const body = scroll.children[0].children[1];
  assert.equal(body.children.length, 50);
  assert.equal(body.children[0].children[1].textContent, "No price");
  assert.equal(body.children[0].children[1].className, "num muted");
  assert.equal(body.children[1].children[1].className, "num");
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
  assert.equal(none.hidden, true);
  search.value = "nothing like it";
  search.listeners.input[0]();
  assert.equal(body.children.length, 0);
  assert.equal(scroll.hidden, true);
  assert.equal(none.hidden, false);
  assert.equal(none.textContent, "No model matches.");
  assert.equal(label.textContent, "Page 1 of 1");
  assert.equal(next.disabled, true);
  search.value = "";
  search.listeners.input[0]();
  assert.equal(scroll.hidden, false);
  assert.equal(none.hidden, true);
  assert.equal(next.disabled, false);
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

test("an older comparison that ends late neither draws over the newer one nor turns the button on", async () => {
  const pending = [];
  const { get } = setup(() => new Promise((done, fail) => pending.push({ done, fail })));
  const button = get("comparison-run");
  const first = button.listeners.click[0]();
  const second = button.listeners.click[0]();
  pending[0].done({ calls: 1, snapshots: 0, incomplete: 0, models: [{ model: "old", cost: 1 }] });
  await first;
  assert.equal(button.disabled, true);
  assert.match(get("comparison-results").children[0].textContent, /Calculating/);
  pending[1].done({ calls: 2, snapshots: 0, incomplete: 0, models: [{ model: "new", cost: 1 }] });
  await second;
  assert.equal(button.disabled, false);
  assert.equal(get("comparison-results").children[2].children[0].children[1].children[0].children[0].textContent, "new");
  // A late failure of an older run is dropped too.
  const third = button.listeners.click[0]();
  const fourth = button.listeners.click[0]();
  pending[2].fail(new Error("old failure"));
  await third;
  assert.equal(button.disabled, true);
  pending[3].done({ calls: 0, snapshots: 0, incomplete: 0, models: [] });
  await fourth;
  assert.match(get("comparison-results").children[0].textContent, /0 eligible calls/);
  // An older run that ends after the newer table is drawn is dropped by its number, not by the button's state.
  const fifth = button.listeners.click[0]();
  const sixth = button.listeners.click[0]();
  pending[5].done({ calls: 2, snapshots: 0, incomplete: 0, models: [{ model: "newest", cost: 1 }] });
  await sixth;
  pending[4].done({ calls: 1, snapshots: 0, incomplete: 0, models: [{ model: "stale", cost: 1 }] });
  await fifth;
  assert.equal(button.disabled, false);
  assert.equal(get("comparison-results").children[2].children[0].children[1].children[0].children[0].textContent, "newest");
});

test("a redraw keeps the old rows on screen, marked busy, until the new result arrives", async () => {
  const pending = [];
  const { get } = setup(() => new Promise(done => pending.push(done)));
  const results = get("comparison-results");
  const attributes = {};
  results.setAttribute = (name, value) => { attributes[name] = value; };
  results.removeAttribute = name => { delete attributes[name]; };
  const firstModel = () => results.children[2].children[0].children[1].children[0].children[0].textContent;
  const button = get("comparison-run");
  const first = button.listeners.click[0]();
  // With no table yet, the message shows as before.
  assert.match(results.children[0].textContent, /Calculating/);
  pending[0]({ calls: 1, snapshots: 0, incomplete: 0, models: [{ model: "old", cost: 1 }] });
  await first;
  const shown = results.children;
  const second = button.listeners.click[0]();
  assert.equal(results.children, shown, "the old table stays while the new comparison runs");
  assert.equal(firstModel(), "old");
  assert.equal(attributes["aria-busy"], "true");
  pending[1]({ calls: 1, snapshots: 0, incomplete: 0, models: [{ model: "new", cost: 1 }] });
  await second;
  assert.equal(firstModel(), "new");
  assert.equal(attributes["aria-busy"], undefined);
});

test("comparison shows exclusions when no rows are eligible", async () => {
  const { get } = setup(async () => ({ calls: 0, snapshots: 3, incomplete: 2, models: [] }));
  await get("comparison-run").listeners.click[0]();
  assert.match(get("comparison-results").children[0].textContent, /0 eligible calls.*3 session snapshots excluded.*2 incomplete rows excluded/);
});

// The Price comparison page holds the picker, so its tests draw the picker. Each pin edit goes to main as one add or remove.
// Unless a test asks for the redraw, a failed state read stands in for it and the card keeps its first list.
function pins(models, options = ["one", "two", "three"], providers, redraw = false) {
  const stub = page();
  const sent = [];
  let compared = 0;
  let saved = models;
  const settings = () => ({ compareModels: saved, compareModelOptions: options, compareModelProviders: providers });
  stub.harbor.modelComparison = async () => { compared++; return { calls: 0, snapshots: 0, incomplete: 0, models: [] }; };
  stub.harbor.setSetting = async (name, value) => {
    sent.push([name, { ...value }]);
    saved = value.remove ? saved.filter(model => model !== value.remove) : [...saved, value.add];
  };
  stub.harbor.state = async () => { if (!redraw) throw new Error("not drawn here"); return { settings: settings() }; };
  vm.runInNewContext(APP + "\n;globalThis.app.renderCompareModels = () => renderCompareModels(state.settings ?? {});", stub.window, { filename: "app.js" });
  stub.window.app.state = { settings: settings() };
  stub.window.app.renderCompareModels();
  let focused = null;
  stub.get("compare-model-picker").focus = () => { focused = "picker"; };
  stub.document.querySelector = selector => {
    const key = /data-key="(.*)"/.exec(selector)?.[1];
    const button = stub.get("compare-model-pins").children.map(item => item.children[1]).find(b => b.dataset.key === key);
    if (button) button.focus = () => { focused = key; };
    return button ?? null;
  };
  return { stub, sent, focused: () => focused, compared: () => compared };
}

test("Price comparison has its own nav link below Suggestions and holds the whole card", () => {
  const html = readFileSync(join(__dirname, "../desktop/index.html"), "utf8");
  const view = name => html.slice(html.indexOf(`<section id="view-${name}"`), html.indexOf("<!--", html.indexOf(`<section id="view-${name}"`)));
  assert.deepEqual([...html.matchAll(/data-view="(\w+)"/g)].map(match => match[1]), ["overview", "activity", "suggestions", "compare", "planner", "budgets", "settings"]);
  assert.match(html, /<li><a href="#compare" data-view="compare"><svg width="18" height="18" [^>]*aria-hidden="true">.*<\/svg>Price comparison<\/a><\/li>/);
  assert.match(APP, /const VIEWS = \[[^\]]*"suggestions", "compare"/);
  assert.doesNotMatch(html, /compare-settings-title|compare-model-default/);
  for (const name of ["settings", "suggestions"]) assert.doesNotMatch(view(name), /compare-model|comparison-|Model price comparison/);
  const compare = view("compare");
  assert.match(compare, /<h1 id="compare-title">Price comparison<\/h1>/);
  assert.match(compare, /<section class="card">/, "only the page section carries the name");
  assert.doesNotMatch(compare, /<h2|comparison-title/);
  for (const id of ["comparison-range", "compare-model-picker"]) assert.match(compare, new RegExp(`<span class="select"><select id="${id}">`));
  assert.match(compare, /<button id="comparison-run" type="button" class="btn">Compare prices<\/button>/);
  assert.match(compare, /<button id="compare-model-add" type="button" class="btn small" disabled>Add<\/button>/);
  assert.match(compare, /id="compare-model-count"/);
  assert.match(compare, /id="compare-model-pins"/);
  assert.match(compare, /id="comparison-results"/);
});

test("the Price comparison link shows its view and marks itself current", () => {
  const stub = page();
  stub.window.location.hash = "#compare";
  vm.runInNewContext(APP + "\n;globalThis.app.route = route;", stub.window, { filename: "app.js" });
  const links = ["suggestions", "compare"].map(view => {
    const link = { dataset: { view }, current: null, setAttribute(name, value) { if (name === "aria-current") link.current = value; }, removeAttribute() { link.current = null; } };
    return link;
  });
  stub.document.querySelectorAll = selector => selector === ".links a" ? links : [];
  stub.window.app.route(false);
  assert.deepEqual(links.map(link => link.current), [null, "page"]);
  assert.equal(stub.get("view-compare").hidden, false);
  for (const name of ["overview", "activity", "suggestions", "budgets", "settings"]) assert.equal(stub.get("view-" + name).hidden, true);
});

test("added models show as rows with a Remove button and a count", () => {
  const { stub } = pins(["one"]);
  const [row] = stub.get("compare-model-pins").children;
  assert.equal(row.children[0].textContent, "one");
  assert.equal(row.children[1].textContent, "Remove");
  assert.equal(stub.get("compare-model-count").textContent, "1 of 10 added.");
  assert.deepEqual(stub.get("compare-model-picker").children.flatMap(group => group.children).map(option => option.value), ["two", "three"]);
});

test("the picker groups its models under plain provider names and keeps each model's place in its group", () => {
  const { stub } = pins(["b1"], ["o1", "b1", "v1", "c1", "a1", "b2", "n1", "own", "a2"], { a1: "anthropic", b1: "bedrock", b2: "bedrock_converse",
    c1: "bedrock", a2: "anthropic", o1: "openai", v1: "vertex_ai-anthropic_models", n1: "new_cloud-ai" });
  const [, ...groups] = stub.get("compare-model-picker").children;
  // Own prices first, then A to Z by name. Bedrock's two lists share one group, and an unknown id is tidied.
  assert.deepEqual(groups.map(group => [group.label, group.children.map(option => option.value)]),
    [["Your own prices", ["own"]], ["Amazon Bedrock", ["c1", "b2"]], ["Anthropic", ["a1", "a2"]],
      ["Google Vertex AI (Anthropic models)", ["v1"]], ["New Cloud Ai", ["n1"]], ["OpenAI", ["o1"]]]);
  assert.ok(groups.flatMap(group => group.children).every(option => option.textContent === option.value));
});

test("Add saves the model, keeps focus on the picker and redraws a shown comparison", async () => {
  const { stub, sent, focused, compared } = pins(["one"]);
  await stub.get("comparison-run").listeners.click[0]();
  const picker = stub.get("compare-model-picker");
  picker.value = "two";
  picker.listeners.change[0]();
  await stub.get("compare-model-add").listeners.click[0]({ currentTarget: stub.get("compare-model-add") });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [["compareModels", { add: "two" }]]);
  assert.equal(focused(), "picker");
  assert.equal(compared(), 2);
});

test("Remove asks main to drop that model and moves focus to the next Remove button, else the picker", async () => {
  const { stub, sent, focused, compared } = pins(["one", "two", "three"], undefined, undefined, true);
  const removeButton = model => stub.get("compare-model-pins").children.find(item => item.children[0].textContent === model).children[1];
  removeButton("two").listeners.click[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent[0], ["compareModels", { remove: "two" }]);
  assert.equal(focused(), "compare:three");
  assert.equal(compared(), 0, "no comparison was on screen, so none runs");
  // The saved list came back and the card was drawn again from it.
  assert.deepEqual(stub.get("compare-model-pins").children.map(item => item.children[0].textContent), ["one", "three"]);
  removeButton("three").listeners.click[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent[1], ["compareModels", { remove: "three" }]);
  assert.deepEqual(stub.get("compare-model-pins").children.map(item => item.children[0].textContent), ["one"]);
  const last = pins(["one"]);
  last.stub.get("compare-model-pins").children[0].children[1].listeners.click[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(last.sent[0], ["compareModels", { remove: "one" }]);
  assert.equal(last.focused(), "picker");
});

test("two quick removals before any redraw each send their own model, so neither comes back", async () => {
  const { stub, sent } = pins(["one", "two"]);
  const [first, second] = stub.get("compare-model-pins").children.map(item => item.children[1]);
  first.listeners.click[0]();
  second.listeners.click[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [["compareModels", { remove: "one" }], ["compareModels", { remove: "two" }]]);
});

test("Add is disabled once 10 models are added", () => {
  const ten = Array.from({ length: 10 }, (_, i) => `m${i}`);
  // Choose a model so this checks the cap independently from the empty selection.
  const draw = models => {
    const { stub } = pins(models, [...ten, "spare"]);
    stub.get("compare-model-picker").value = "spare";
    stub.window.app.renderCompareModels();
    return stub;
  };
  const full = draw(ten);
  assert.equal(full.get("compare-model-add").disabled, true);
  assert.equal(full.get("compare-model-count").textContent, "10 of 10 added.");
  assert.equal(draw(ten.slice(0, 9)).get("compare-model-add").disabled, false);
});

test("comparison range choices follow the ledger and preserve the selected range", () => {
  const stub = setup(async () => ({}));
  stub.window.app.state = { comparisonRanges: [1, 7, 30, 90], settings: {} };
  stub.get("comparison-range").value = "7";
  stub.window.app.render();
  assert.deepEqual(stub.get("comparison-range").children.map(option => option.value), ["1", "7", "30", "90"]);
  assert.equal(stub.get("comparison-range").value, "7");
});

test("every provider in the price list has a plain name", () => {
  const { models } = JSON.parse(readFileSync(join(__dirname, "../desktop/prices.json"), "utf8"));
  const js = readFileSync(join(__dirname, "../desktop/app.js"), "utf8");
  const names = vm.runInNewContext(js.match(/const PROVIDER_NAMES = \{[\s\S]*?\n\};/)[0] + "\nPROVIDER_NAMES");
  const missing = [...new Set(Object.values(models).map(model => model.provider))].filter(id => !names[id]);
  assert.deepEqual(missing, []);
});

test("comparison rows mark added models only", async () => {
  const { window, get } = setup(async () => ({ calls: 1, snapshots: 0, incomplete: 0, models: [{ model: "used", cost: 1 }, { model: "added", cost: 2 }] }));
  window.app.state = { settings: { compareModels: ["added"] } };
  await get("comparison-run").listeners.click[0]();
  const body = get("comparison-results").children[2].children[0].children[1];
  const chips = body.children.map(row => row.children[0].children.filter(chip => typeof chip === "object").map(chip => chip.textContent));
  assert.deepEqual(chips, [[], ["Added"]]);
});
