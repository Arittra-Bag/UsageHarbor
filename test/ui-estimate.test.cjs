"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { page, APP } = require("./page.cjs");
const { unedited } = require("../desktop/preflight.cjs");

const START = { model: "claude-x", calls: 12, input: 5000, cached: 3000, cacheWrite: 1000, cacheWrite1h: 600, output: { low: 10, middle: 200, high: 700 }, models: ["claude-x"],
  recorded: { cost: 1.2, other: 0, unnamed: 0, unpriced: 0 }, subagents: null };
const FOUND = { status: "estimated", model: "claude-x", calls: 12, inputTokens: 60000, low: 0.5, middle: 1.25, high: 3, source: "LiteLLM", fetchedAt: "2026-12-02",
  custom: false, listed: true, assumptions: ["First.", "Second."], reason: null };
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
  stub.harbor.estimateRun = async request => { sent.push(JSON.parse(JSON.stringify(request))); return { ...await run(request), usual: unedited({ ...request, model: request.model || null }, start) }; };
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
  const request = { ...START };
  for (const extra of ["models", "recorded", "subagents"]) delete request[extra];
  assert.deepEqual(sent, [request]);
  assert.equal(get("estimate-agents").hidden, true);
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
  assert.match(get("estimate-result").children[2].textContent, /^Uses the price you typed for this model\. The rest comes from the LiteLLM price list of /);
  // The list does not have this model, so nothing comes from it.
  const own = setup({ run: async () => ({ ...FOUND, custom: true, listed: false }) });
  await own.open();
  assert.equal(own.get("estimate-result").children[2].textContent, "Uses the price you typed for this model.");
  const retired = setup({ run: async () => ({ ...FOUND, listed: false }) });
  await retired.open();
  assert.doesNotMatch(retired.get("estimate-result").children.map(line => line.textContent).join(), /LiteLLM/);
});

test("the card says it covers the main agent, what subagents added and which models it mixed", async () => {
  const line = async over => {
    const { get, open } = setup({ start: { ...START, ...over } });
    await open();
    return get("estimate-agents").hidden ? null : get("estimate-agents").textContent;
  };
  assert.equal(await line({ subagents: { calls: 15, cost: 0.13125, unpriced: 0 } }),
    "This covers the main agent only. Its subagents made 15 calls in that session, which added $0.13. The workload forecast includes them.");
  assert.equal(await line({ subagents: { calls: 1, cost: null, unpriced: 1 } }),
    "This covers the main agent only. Its subagents made 1 call in that session, with no known price. The workload forecast includes them.");
  assert.equal(await line({ subagents: { calls: 3, cost: 1, unpriced: 1 } }),
    "This covers the main agent only. Its subagents made 3 calls in that session, which added $1.00 without the 1 that has no price. The workload forecast includes them.");
  const recorded = over => ({ recorded: { ...START.recorded, ...over } });
  assert.equal(await line({ models: ["claude-x", "gpt-x"], ...recorded({ other: 4 }) }),
    "The main agent made 12 calls in that session. 4 ran on gpt-x. This estimate uses claude-x for all 12.");
  assert.equal(await line({ models: ["claude-x", "gpt-x", "mine"], ...recorded({ other: 5, unpriced: 1 }) }),
    "The main agent made 12 calls in that session. 5 ran on gpt-x and mine. 1 has no known price. The rest were recorded at $1.20, and this estimate uses claude-x for all 12.");
  assert.equal(await line(recorded({ unnamed: 1, unpriced: 2 })),
    "The main agent made 12 calls in that session. 1 names no model. 2 have no known price. The rest were recorded at $1.20, and this estimate uses claude-x for all 12.");
  assert.equal(await line(recorded({ cost: null, unpriced: 12 })), "The main agent made 12 calls in that session. 12 have no known price.");
  assert.equal(await line({ model: null, models: [], ...recorded({ unnamed: 12 }) }),
    "The main agent made 12 calls in that session. 12 name no model. All 12 were recorded at $1.20. Choose the model to price them on.");
});

test("typing before main answers still fills the model list and is kept", async () => {
  const stub = setup();
  let answer;
  stub.harbor.estimateStart = () => new Promise(done => { answer = done; });
  await stub.open();
  assert.equal(stub.get("estimate-model").children.length, 4, "the list is there while main works");
  stub.get("estimate-calls").value = "7";
  stub.get("estimate-form").listeners.input[0]();
  answer({ days: 30, tool: "claude-code", start: START });
  await settle();
  assert.equal(stub.get("estimate-calls").value, "7");
  assert.equal(stub.get("estimate-input").value, "");
  assert.equal(stub.get("estimate-model").children.length, 4);
  assert.equal(stub.get("estimate-from").textContent, "These are your own numbers, not your usual session's.");
  assert.equal(stub.sent.length, 0);
});

test("the first edit takes away what was said about the usual session", async () => {
  const { get, open, submit } = setup({ start: { ...START, subagents: { calls: 1, cost: 1, unpriced: 0 } } });
  await open();
  assert.equal(get("estimate-agents").hidden, false);
  get("estimate-model").value = "gpt-x";
  get("estimate-form").listeners.input[0]();
  for (const step of [async () => {}, submit, open]) {
    await step();
    assert.equal(get("estimate-from").textContent, "These are your own numbers, not your usual session's.");
    assert.equal(get("estimate-agents").hidden, true);
  }
});

test("opening the page again after an edit refills the list, keeps the choice and reruns the old result", async () => {
  let priced = false;
  const stub = setup({ run: async () => priced ? FOUND : { ...FOUND, status: "unavailable", low: null, middle: null, high: null, reason: "No price for this model." } });
  await stub.open();
  stub.get("estimate-model").value = "mystery";
  stub.get("estimate-form").listeners.input[0]();
  await stub.submit();
  assert.equal(stub.get("estimate-result").children[0].textContent, "No price for this model.");
  priced = true;
  stub.window.app.state = { settings: { compareModelOptions: ["mystery", "claude-x"], compareModelProviders: { "claude-x": "anthropic" } } };
  await stub.open();
  assert.equal(stub.get("estimate-model").value, "mystery");
  assert.deepEqual(stub.get("estimate-model").children.slice(1).flatMap(group => group.children).map(option => option.value), ["mystery", "claude-x"]);
  assert.match(stub.get("estimate-result").children[0].textContent, /^Estimate for/);
  assert.equal(stub.starts(), 1, "an edited card does not read the usual session again");
});

test("a card that loses its usual session empties its fields and its result", async () => {
  const stub = setup();
  await stub.open();
  stub.harbor.estimateStart = async () => ({ days: 30, tool: null, start: null });
  await stub.open();
  assert.equal(stub.get("estimate-calls").value, "");
  assert.equal(stub.get("estimate-result").children.length, 0);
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
  assert.equal(sent[1].cached, null, "an empty field is not a number, which main refuses by name");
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

test("the recorded cost shows whenever the middle figure is more than 5% off it, while the form holds the usual session", async () => {
  const note = "Those calls were recorded at $4.32, which is more than 5% away from the middle figure. The workload forecast follows growing history and each model, so it can be closer.";
  const recorded = over => ({ ...START, recorded: { ...START.recorded, cost: 4.3185, ...over }, gap: { extras: [], followed: true } });
  const at = async (middle, start = recorded()) => {
    const card = setup({ start, run: async () => ({ ...FOUND, middle }) });
    await card.open();
    const agents = card.get("estimate-agents");
    return { ...card, agents, line: agents.hidden ? null : agents.textContent };
  };
  // One model and a price on every call, but a history that grew across a price tier.
  assert.equal((await at(3.1498)).line, `The main agent made 12 calls in that session. ${note}`);
  assert.equal((await at(4.6)).line, `The main agent made 12 calls in that session. ${note}`, "too high counts as much as too low");
  for (const middle of [4.3185, 4.11, 4.53]) assert.equal((await at(middle)).line, null, "within 5% there is nothing to say");
  assert.equal((await at(3.1498, { ...recorded({ other: 4 }), models: ["claude-x", "gpt-x"] })).line,
    `The main agent made 12 calls in that session. 4 ran on gpt-x. This estimate uses claude-x for all 12. ${note}`);
  // Part of the cost is not known, so there is no whole to compare. The part is still named.
  assert.match((await at(3.1498, recorded({ unpriced: 1 }))).line, /1 has no known price\. The rest were recorded at \$4\.32, and this estimate uses claude-x for all 12\.$/);
  const card = await at(3.1498);
  await card.submit();
  assert.equal(card.agents.hidden, false, "pressing the button without a change keeps it");
  card.get("estimate-calls").value = "13";
  card.get("estimate-form").listeners.input[0]();
  await card.submit();
  assert.equal(card.agents.hidden, true);
});

test("the forecast is called closer only when it follows the reason, and fast mode is named as one", async () => {
  const line = async gap => {
    const card = setup({ start: { ...START, recorded: { ...START.recorded, cost: 1.44 }, gap }, run: async () => ({ ...FOUND, middle: 0.72 }) });
    await card.open();
    return card.get("estimate-agents").textContent;
  };
  const lead = "The main agent made 12 calls in that session. Those calls were recorded at $1.44, which is more than 5% away from the middle figure.";
  assert.equal(await line({ extras: ["fast mode"], followed: false }), `${lead} They also paid for fast mode, which neither this estimate nor the workload forecast counts.`);
  assert.equal(await line({ extras: [], followed: false }), lead);
  assert.equal(await line({ extras: [], followed: true }), `${lead} The workload forecast follows growing history and each model, so it can be closer.`);
});

test("a change marks the figures as out of date until the button is pressed", async () => {
  const { get, open, submit } = setup();
  await open();
  const edit = () => { for (const listener of get("estimate-form").listeners.input) listener(); };
  edit();
  edit();
  assert.equal(get("estimate-result").children[0].textContent, "Out of date. Press Estimate cost to update these figures.");
  assert.equal(get("estimate-result").children.length, 4, "the figures stay in place");
  await submit();
  assert.match(get("estimate-result").children[0].textContent, /^Estimate for/);
});

test("a reply that lands after an edit is dropped", async () => {
  const pending = [];
  const { get, open } = setup({ run: () => new Promise(done => pending.push(done)) });
  await open();
  for (const listener of get("estimate-form").listeners.input) listener();
  pending[0](FOUND);
  await settle();
  assert.deepEqual(get("estimate-result").children.map(line => line.textContent), ["Press Estimate cost to see the cost."]);
});

test("a decimal point in a whole number field is refused, and a share keeps its own", async () => {
  const { get, open, submit, sent, window } = setup();
  await open();
  for (const [value, whole] of [["1.000", NaN], ["1000", 1000]]) {
    get("estimate-calls").step = "1";
    get("estimate-calls").value = value;
    await submit();
    assert.equal(sent.at(-1).calls, Number.isNaN(whole) ? null : whole);
  }
  vm.runInNewContext("globalThis.app.number = plannerNumber", window);
  Object.assign(get("what-if-share"), { step: "any", value: "87.5", validity: {} });
  assert.equal(window.app.number("what-if-share"), 87.5);
  const html = readFileSync(join(__dirname, "../desktop/index.html"), "utf8");
  for (const id of ["workload-times", "workload-limit", "what-if-input", ...FIELDS.map(id => "estimate-" + id)]) assert.match(html, new RegExp(`id="${id}"[^>]* step="1"`));
});

test("numbers typed back to the usual session's are the usual session's again", async () => {
  const { get, open, submit, starts } = setup({ start: { ...START, subagents: { calls: 1, cost: 1, unpriced: 0 } } });
  await open();
  const filled = get("estimate-from").textContent;
  const type = value => { get("estimate-calls").value = value; for (const listener of get("estimate-form").listeners.input) listener(); };
  type("13");
  await submit();
  assert.equal(get("estimate-from").textContent, "These are your own numbers, not your usual session's.");
  assert.equal(get("estimate-agents").hidden, true);
  type("12");
  await submit();
  assert.equal(get("estimate-from").textContent, filled);
  assert.match(get("estimate-agents").textContent, /^This covers the main agent only/);
  await open();
  assert.equal(starts(), 2, "so the page reads the usual session again");
});

test("the card says when the usual session was picked across accounts", async () => {
  const line = async accounts => {
    const { get, open, harbor } = setup();
    harbor.estimateStart = async () => ({ days: 30, tool: "claude-code", accounts, start: START });
    await open();
    return get("estimate-from").textContent;
  };
  assert.equal(await line(2), "Filled in from your usual Claude Code session across all your accounts in the last 30 days. Token counts are its averages per call.");
  assert.equal(await line(1), "Filled in from your usual Claude Code session in the last 30 days. Token counts are its averages per call.");
});
