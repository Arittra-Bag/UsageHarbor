"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { page, APP } = require("./page.cjs");

const MAIN = { name: "Main agent", model: "claude-x", calls: 12, repeats: 1, input: 5000, growth: 300, output: 200, cacheShare: 0.683, cacheWriteShare: 0.305, cacheWrite1hShare: 0.286, retry: null };
const SUB = { ...MAIN, name: "Subagents", calls: 4, growth: 0 };
const FOUND = { status: "estimated", stages: [{ name: "Main agent", model: "claude-x", calls: 12, inputTokens: 60000, expected: 1.25, worst: 1.25, reason: null },
  { name: "Subagents", model: "claude-x", calls: 4, inputTokens: 20000, expected: 0.5, worst: 0.5, reason: null }], calls: 16, inputTokens: 80000, expected: 1.75, worst: 1.75,
  dominant: "Main agent", source: "LiteLLM", fetchedAt: "2026-12-02", custom: false, assumptions: ["First.", "Second."] };
const settle = () => new Promise(resolve => setImmediate(resolve));

// The card with its page not opened yet. sent collects each request to main, and focused the ids that took focus.
function setup({ stages = [MAIN, SUB], run = async () => FOUND } = {}) {
  const stub = page();
  const sent = [];
  const focused = [];
  let starts = 0;
  // The fields of a stage are made by the card, so they are found by id among its nodes.
  const make = stub.document.createElement;
  const made = [];
  stub.document.createElement = tag => {
    const node = make(tag);
    node.validity = {};
    node.focus = () => { focused.push(node.id); };
    made.push(node);
    return node;
  };
  const get = id => made.find(node => node.id === id) ?? stub.get(id);
  stub.document.getElementById = get;
  for (const id of ["times", "chance", "limit"]) stub.get("workload-" + id).validity = {};
  stub.get("workload-times").value = "1";
  stub.get("workload-retry").value = "no";
  for (const id of ["details", "retry-guess"]) stub.get("workload-" + id).hidden = true;
  stub.harbor.workloadStart = async () => { starts++; return { days: 30, tool: stages && "claude-code", stages }; };
  stub.harbor.workloadRun = request => { sent.push(JSON.parse(JSON.stringify(request))); return run(request); };
  vm.runInNewContext(APP + "\n;globalThis.app.route = route;", stub.window, { filename: "app.js" });
  stub.window.app.state = { settings: { compareModelOptions: ["gpt-x", "claude-x"], compareModelProviders: { "gpt-x": "openai", "claude-x": "anthropic" } } };
  const fire = async (id, type) => { get(id).listeners[type][0]({ preventDefault() {} }); await settle(); await settle(); };
  const open = async () => { stub.window.location.hash = "#planner"; stub.window.app.route(false); await settle(); await settle(); };
  const boxes = () => get("workload-stages").children;
  // A field of the stage at a place in the list, by the end of its id.
  const field = (at, key) => boxes()[at].querySelectorAll("input,select").find(node => node.id.endsWith("-" + key));
  const remove = async at => { boxes()[at].querySelector("button").listeners.click[0](); await settle(); };
  const lines = () => get("workload-result").children.map(node => node.textContent);
  return { ...stub, get, sent, focused, fire, open, boxes, field, remove, lines, submit: () => fire("workload-form", "submit"), starts: () => starts };
}

test("the card sits under the cost estimate, and every control has a label", () => {
  const html = readFileSync(join(__dirname, "../desktop/index.html"), "utf8");
  const view = html.slice(html.indexOf('<section id="view-planner" class="view"'), html.indexOf("<!-- Budgets -->"));
  assert.ok(view.indexOf('aria-labelledby="estimate-title"') < view.indexOf('<section class="card" aria-labelledby="workload-title">'));
  for (const id of ["times", "retry", "chance", "limit"]) assert.match(view, new RegExp(`<label class="field">[^<]+(<span class="select"><select|<input type="number") id="workload-${id}"`));
  assert.match(html, /<script src="plan-estimate\.js" defer><\/script>\s*<script src="plan-workload\.js" defer><\/script>/);
});

test("nothing is worked out until the page opens, and a redraw asks nothing", async () => {
  const { window, open, starts, sent } = setup();
  window.app.route(false);
  await settle();
  assert.equal(starts(), 0);
  await open();
  assert.deepEqual([starts(), sent.length], [1, 1]);
  try { window.app.render(); } catch {}
  await settle();
  assert.deepEqual([starts(), sent.length], [1, 1]);
});

test("the card opens with one sentence and one figure from the usual session, and the details stay folded", async () => {
  const { get, open, sent, lines } = setup();
  await open();
  assert.equal(get("workload-from").textContent, "Based on your usual Claude Code session in the last 30 days.");
  assert.deepEqual(lines().slice(0, 3), ["A run like your usual session costs about", "$1.75", "Main agent costs the most."]);
  assert.equal(get("workload-details").hidden, true);
  assert.deepEqual(sent, [[MAIN, SUB]], "the shares survive the trip through percent");
  const [head, first] = get("workload-result").querySelectorAll("tr");
  assert.deepEqual(head.children.map(cell => cell.textContent), ["Stage", "Calls", "Expected"], "no worst case column without retries");
  assert.deepEqual(first.children.map(cell => cell.textContent), ["Main agent", "12", "$1.25"]);
  assert.ok(lines().includes("16 calls and 80,000 input tokens in all, before retries."));
  assert.deepEqual(get("workload-result").querySelector(".notes").children.map(line => line.textContent), ["First.", "Second."]);
});

test("one stage needs no table and names no stage", async () => {
  const { get, open, lines } = setup({ stages: [MAIN], run: async () => ({ ...FOUND, stages: FOUND.stages.slice(0, 1) }) });
  await open();
  assert.equal(get("workload-result").querySelectorAll("table").length, 0);
  assert.equal(lines().includes("Main agent costs the most."), false);
});

test("how many times multiplies every stage's repeats", async () => {
  const { get, open, submit, sent, lines } = setup({ stages: [MAIN, { ...SUB, repeats: 3 }] });
  await open();
  get("workload-times").value = "20";
  await submit();
  assert.deepEqual(sent[1].map(stage => stage.repeats), [20, 60]);
  assert.equal(lines()[0], "20 runs like your usual session cost about");
  get("workload-times").value = "";
  await submit();
  assert.equal(sent.length, 2);
  assert.deepEqual(lines(), ["Type how many times as a whole number, 1 or more."]);
});

test("a retry choice shows the chance and limit it uses as the person's assumption", async () => {
  const html = readFileSync(join(__dirname, "../desktop/index.html"), "utf8");
  assert.match(html, /id="workload-retry-note">These two are your assumption, not measured from your logs\./);
  const { get, open, fire, submit, sent, lines } = setup({ run: async () => ({ ...FOUND, worst: 7 }) });
  await open();
  get("workload-retry").value = "sometimes";
  await fire("workload-retry", "change");
  assert.deepEqual([get("workload-retry-guess").hidden, get("workload-chance").value, get("workload-limit").value], [false, "5", "3"]);
  await submit();
  assert.deepEqual(sent[1].map(stage => stage.retry), [{ chance: 0.05, cap: 3 }, { chance: 0.05, cap: 3 }]);
  assert.equal(lines()[2], "At worst, if every call needs all its retries: $7.00.");
  assert.deepEqual(get("workload-result").querySelectorAll("tr").map(row => row.children[3].textContent), ["Worst case", "$1.25", "$0.50"]);
  get("workload-retry").value = "no";
  await fire("workload-retry", "change");
  assert.equal(get("workload-retry-guess").hidden, true);
  await submit();
  assert.equal(sent[2][0].retry, null);
});

test("no limit on retries shows the reason instead of a worst figure", async () => {
  const reason = "Retries have no limit, so there is no worst case.";
  const { get, open, fire, submit, sent, lines } = setup({ run: async () => ({ ...FOUND, worst: null, stages: FOUND.stages.map(stage => ({ ...stage, worst: null, reason })) }) });
  await open();
  get("workload-retry").value = "often";
  await fire("workload-retry", "change");
  get("workload-limit").value = "";
  await submit();
  assert.deepEqual(sent[1][0].retry, { chance: 0.2, cap: null });
  assert.equal(lines()[2], reason);
  assert.equal(get("workload-result").querySelectorAll("tr")[1].children[3].textContent, "No limit");
});

test("with too few sessions the card says why and opens one empty stage", async () => {
  const { get, open, sent, boxes, field } = setup({ stages: null });
  await open();
  assert.match(get("workload-from").textContent, /^No tool here has 3 sessions with 3 or more calls in the last 30 days/);
  assert.equal(get("workload-details").hidden, false);
  assert.equal(boxes().length, 1);
  assert.deepEqual([field(0, "name").value, field(0, "model").value, field(0, "calls").value], ["Main agent", "", ""]);
  assert.equal(sent.length, 0);
});

test("adding and removing a stage moves focus to a stage that is there", async () => {
  const { open, boxes, field, fire, remove, focused, submit, sent, lines } = setup();
  await open();
  const removes = () => boxes().map(box => box.querySelector("button").hidden);
  await fire("workload-add", "click");
  assert.equal(boxes().length, 3);
  assert.equal(focused.at(-1), field(2, "name").id);
  assert.deepEqual([field(2, "name").value, field(2, "calls").value, field(2, "cacheShare").value], ["Stage 3", "4", "68.3"], "a new stage copies the last one");
  await submit();
  assert.equal(sent[1].length, 3);
  assert.equal(lines()[0], "A run like this costs about");
  const last = field(2, "name").id;
  await remove(1);
  assert.equal(focused.at(-1), last, "the stage that took its place");
  await remove(1);
  assert.equal(focused.at(-1), field(0, "name").id);
  assert.deepEqual(removes(), [true], "the only stage cannot be removed");
  assert.deepEqual(boxes().map(box => box.querySelector("h3").textContent), ["Stage 1"]);
});

test("edited stages survive opening the page again, and an error opens the details", async () => {
  let fail = false;
  const { get, open, field, fire, submit, starts } = setup({ run: async () => { if (fail) throw new Error("Error invoking remote method 'harbor:workload-run': Error: Main agent: choose a model."); return FOUND; } });
  await open();
  field(0, "calls").value = "99";
  await fire("workload-details", "input");
  await open();
  assert.equal(starts(), 2);
  assert.equal(field(0, "calls").value, "99");
  fail = true;
  await submit();
  assert.equal(get("workload-result").children[0].textContent, "Main agent: choose a model.");
  assert.equal(get("workload-details").hidden, false);
});

test("a model with no price is named and no figure is shown", async () => {
  const reason = "There is no known price for mystery.";
  const { open, lines } = setup({ stages: [MAIN, { ...SUB, model: "mystery" }],
    run: async () => ({ ...FOUND, status: "unavailable", expected: null, worst: null, dominant: null, stages: [FOUND.stages[0], { ...FOUND.stages[1], expected: null, worst: null, reason }] }) });
  await open();
  assert.deepEqual(lines(), [`Subagents: ${reason}`, "You can add a price in Sources and settings."]);
});

test("a typed price is named as the owner's own", async () => {
  const { open, lines } = setup({ run: async () => ({ ...FOUND, custom: true }) });
  await open();
  assert.ok(lines().some(line => line.startsWith("Uses a price you typed.")));
});

test("an older forecast that ends late never draws over a newer one", async () => {
  const pending = [];
  const { open, submit, lines } = setup({ run: () => new Promise(done => pending.push(done)) });
  await open();
  await submit();
  pending[1]({ ...FOUND, expected: 2 });
  await settle();
  pending[0]({ ...FOUND, expected: 1 });
  await settle();
  assert.equal(lines()[1], "$2.00");
});
