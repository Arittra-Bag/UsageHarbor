"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { page, APP } = require("./page.cjs");

const START = { model: "claude-x", calls: 12, input: 5000, cached: 3000, cacheWrite: 1000, cacheWrite1h: 600, output: { low: 10, middle: 200, high: 700 } };
const FOUND = { status: "estimated", model: "claude-x", calls: 12, inputTokens: 60000, low: 0.5, middle: 1.25, high: 3, source: "LiteLLM", fetchedAt: "2026-12-02",
  custom: false, assumptions: ["First.", "Second."], reason: null };
const FIELDS = ["calls", "input", "cached", "cache-write", "cache-write-1h", "low", "middle", "high"];
const settle = () => new Promise(resolve => setImmediate(resolve));

// The card with its page not opened yet. sent collects each request to main.
function setup({ start = START, run = async () => FOUND } = {}) {
  const stub = page();
  const sent = [];
  let starts = 0;
  for (const id of FIELDS) stub.get("estimate-" + id).validity = {};
  stub.get("estimate-tokens").hidden = true;
  stub.harbor.estimateStart = async () => { starts++; return { days: 30, tool: start && "claude-code", start }; };
  stub.harbor.estimateRun = request => { sent.push(JSON.parse(JSON.stringify(request))); return run(request); };
  vm.runInNewContext(APP + "\n;globalThis.app.route = route;", stub.window, { filename: "app.js" });
  stub.window.app.state = { settings: { compareModelOptions: ["gpt-x", "claude-x", "mine"], compareModelProviders: { "gpt-x": "openai", "claude-x": "anthropic" } } };
  const open = async () => { stub.window.location.hash = "#planner"; stub.window.app.route(false); await settle(); await settle(); };
  const submit = async () => { stub.get("estimate-form").listeners.submit[0]({ preventDefault() {} }); await settle(); };
  return { ...stub, sent, open, submit, starts: () => starts };
}

test("Resource Planner has its own nav link below Price comparison and one card per feature", () => {
  const html = readFileSync(join(__dirname, "../desktop/index.html"), "utf8");
  assert.match(html, /<li><a href="#planner" data-view="planner"><svg [^>]*aria-hidden="true">.*<\/svg>Resource Planner<\/a><\/li>/);
  const view = html.slice(html.indexOf('<section id="view-planner" class="view"'), html.indexOf("<!-- Budgets -->"));
  assert.match(view, /<h1 id="planner-title">Resource Planner<\/h1>/);
  assert.match(view, /<section class="card" aria-labelledby="estimate-title">/);
  for (const id of ["model", ...FIELDS]) assert.match(view, new RegExp(`<label class="field">[^<]+(<span class="select"><select|<input type="number") id="estimate-${id}"`));
  assert.match(html, /<script src="plan-estimate\.js" defer><\/script>/);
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

test("the card opens filled in from the usual session, with three figures, the price date and the assumptions", async () => {
  const { get, open, sent } = setup();
  await open();
  assert.equal(get("estimate-from").textContent, "Filled in from your usual Claude Code session in the last 30 days. Token counts are its averages per call.");
  assert.equal(get("estimate-model").value, "claude-x");
  assert.deepEqual(get("estimate-model").children.slice(1).map(group => [group.label, group.children.map(option => option.value)]),
    [["Your own prices", ["mine"]], ["Anthropic", ["claude-x"]], ["OpenAI", ["gpt-x"]]]);
  assert.deepEqual(sent, [START]);
  assert.equal(get("estimate-tokens").hidden, true, "the token counts stay folded");
  const [title, figures, price, notes] = get("estimate-result").children;
  assert.equal(title.textContent, "Estimate for 12 calls to claude-x, 60,000 input tokens in all.");
  assert.deepEqual(figures.children.map(figure => figure.children.map(line => line.textContent)), [["Low", "$0.50"], ["Middle", "$1.25"], ["High", "$3.00"]]);
  assert.match(price.textContent, /^API prices from the LiteLLM price list of .*2026.*\.$/);
  assert.deepEqual(notes.children.map(line => line.textContent), ["First.", "Second."]);
});

test("with too few sessions the fields stay empty and the card says why", async () => {
  const { get, open, sent } = setup({ start: null });
  await open();
  assert.match(get("estimate-from").textContent, /^These fields start empty\. No tool here has 3 sessions with 3 or more calls in the last 30 days/);
  for (const id of ["model", ...FIELDS]) assert.equal(get("estimate-" + id).value, "");
  assert.equal(get("estimate-tokens").hidden, false);
  assert.equal(sent.length, 0);
});

test("a model with no price says so and shows no figure", async () => {
  const { get, open } = setup({ start: { ...START, model: "mystery" }, run: async () => ({ ...FOUND, status: "unavailable", low: null, middle: null, high: null, reason: "No price for this model." }) });
  await open();
  assert.equal(get("estimate-model").value, "mystery");
  assert.equal(get("estimate-model").children[0].value, "mystery");
  const lines = get("estimate-result").children;
  assert.deepEqual(lines.map(line => line.textContent), ["No price for this model.", "You can add a price in Sources and settings."]);
});

test("a typed price is named as the owner's own", async () => {
  const { get, open } = setup({ run: async () => ({ ...FOUND, custom: true }) });
  await open();
  assert.match(get("estimate-result").children[2].textContent, /^Uses the price you typed for this model\./);
});

test("edited fields are sent as typed, survive opening the page again, and an error opens the token counts", async () => {
  let fail = false;
  const { get, open, submit, sent } = setup({ run: async () => { if (fail) throw new Error("Error invoking remote method 'harbor:estimate-run': Error: Type it again."); return FOUND; } });
  await open();
  get("estimate-calls").value = "3";
  get("estimate-cached").value = "";
  get("estimate-form").listeners.input[0]();
  await submit();
  assert.equal(sent[1].calls, 3);
  assert.equal("cached" in sent[1], false, "an empty field is left out");
  await open();
  assert.equal(get("estimate-calls").value, "3");
  fail = true;
  await submit();
  assert.equal(get("estimate-result").children[0].textContent, "Type it again.");
  assert.equal(get("estimate-tokens").hidden, false);
});

test("an older estimate that ends late never draws over a newer one", async () => {
  const pending = [];
  const { get, open, submit } = setup({ run: () => new Promise(done => pending.push(done)) });
  await open();
  await submit();
  pending[1]({ ...FOUND, model: "newer" });
  await settle();
  pending[0]({ ...FOUND, model: "older" });
  await settle();
  assert.match(get("estimate-result").children[0].textContent, /to newer,/);
});
