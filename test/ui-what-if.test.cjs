"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { page, APP } = require("./page.cjs");

const NOW = { days: 30, model: "claude-x", calls: 1234, snapshots: 0, incomplete: 0, cacheShareNow: 0.62, baseline: 68.5, changed: 68.5, difference: 0, percent: 0,
  fetchedAt: "2026-12-02", listed: true, custom: false, noCachePrice: false, cacheLowered: false, reason: null };
const LESS = { ...NOW, changed: 56.2, difference: -12.3, percent: -17.956 };
const UNKNOWN = { baseline: null, changed: null, difference: null, percent: null };
const settle = () => new Promise(resolve => setImmediate(resolve));

// The card with its page not opened yet. sent collects each request to main.
function setup(run = async (_days, change) => change.cacheShare === null && change.maxInput === null ? NOW : LESS) {
  const stub = page();
  const { get } = stub;
  const sent = [];
  get("what-if-range").value = "30";
  for (const id of ["what-if-share", "what-if-input"]) get(id).validity = {};
  stub.harbor.whatIf = (days, change) => { sent.push(JSON.parse(JSON.stringify({ days, ...change }))); return run(days, change); };
  vm.runInNewContext(APP + "\n;globalThis.app.route = route;", stub.window, { filename: "app.js" });
  stub.window.app.state = { settings: { compareModelOptions: ["gpt-x", "claude-x"], compareModelProviders: { "gpt-x": "openai", "claude-x": "anthropic" } } };
  const open = async () => { stub.window.location.hash = "#planner"; stub.window.app.route(false); await settle(); await settle(); };
  const submit = async () => { get("what-if-form").listeners.submit[0]({ preventDefault() {} }); await settle(); };
  const type = (id, value) => { get(id).value = value; get("what-if-form").listeners.input[0](); };
  const choose = async (id, value) => { get(id + "-choices").listeners.click[0]({ target: { closest: () => ({ dataset: { value } }) } }); await settle(); };
  const lead = () => get("what-if-result").children[0].textContent;
  const figures = () => get("what-if-result").children[1].children.map(figure => figure.children.map(line => line.textContent));
  const notes = () => get("what-if-result").children[2].children.map(line => line.textContent);
  return { ...stub, sent, open, submit, type, choose, lead, figures, notes };
}

test("the card is the last one on the page, each field has a label and each ready choice shows the value it sets", () => {
  const html = readFileSync(join(__dirname, "../desktop/index.html"), "utf8");
  const view = html.slice(html.indexOf('<section id="view-planner"'), html.indexOf("<!-- Budgets -->"));
  const card = view.slice(view.lastIndexOf('<section class="card"'));
  assert.match(card, /^<section class="card" aria-labelledby="what-if-title">/);
  for (const id of ["range", "model", "share", "input"]) assert.match(card, new RegExp(`<label class="field">[^<]+(<span class="select"><select|<input type="number") id="what-if-${id}"`));
  const choices = [...card.matchAll(/<button type="button" data-value="(\d*)">([^<]+)<\/button>/g)].map(([, value, shown]) => [value, shown]);
  assert.deepEqual(choices, [["", "No change"], ["50", "50%"], ["75", "75%"], ["90", "90%"],
    ["", "No change"], ["200000", "200,000"], ["100000", "100,000"], ["50000", "50,000"]]);
  assert.match(card, /It does not say whether the answers would be as good, or whether the model would have written the same amount\./);
  assert.match(html, /<script src="plan-estimate\.js" defer><\/script>\s*(?:<script src="plan-[\w-]+\.js" defer><\/script>\s*)*<script src="plan-what-if\.js" defer><\/script>\s*(?:<script src="plan-[\w-]+\.js" defer><\/script>\s*)*<script src="app\.js" defer>/);
});

test("the card asks once when the page opens, starts on the most used model and shows the real share", async () => {
  const { window, get, open, sent, lead, figures } = setup();
  assert.equal(sent.length, 0);
  await open();
  assert.deepEqual(sent, [{ days: 30, model: null, cacheShare: null, maxInput: null }]);
  try { window.app.render(); } catch {}
  await settle();
  assert.equal(sent.length, 1, "a redraw asks nothing");
  assert.equal(get("what-if-model").value, "claude-x");
  assert.equal(get("what-if-share-now").textContent, "Your real share in the last 30 days is 62%.");
  assert.equal(lead(), "Nothing is changed yet. Pick a value above to see the difference.");
  assert.deepEqual(figures(), [["Without the change", "$68.50"]]);
});

test("a ready choice fills its field and leads with the difference, then both totals and what was priced", async () => {
  const { get, open, choose, sent, lead, figures, notes } = setup();
  await open();
  await choose("what-if-share", "90");
  assert.equal(get("what-if-share").value, "90");
  assert.deepEqual(sent[1], { days: 30, model: "claude-x", cacheShare: 0.9, maxInput: null });
  assert.equal(lead(), "That would have cost $12.30 less, 18% down.");
  assert.deepEqual(figures(), [["Without the change", "$68.50"], ["With the change", "$56.20"]]);
  assert.equal(notes()[0], "The change: 90% of all input read from the cache.");
  assert.equal(notes()[1], "All 1,234 calls in the last 30 days are priced at claude-x, whichever model they used.");
  assert.match(notes()[2], /^API prices from the LiteLLM price list of .*2026.*\.$/);
  await choose("what-if-input", "100000");
  assert.deepEqual(sent[2], { days: 30, model: "claude-x", cacheShare: 0.9, maxInput: 100000 });
  assert.equal(notes()[0], "The change: 90% of all input read from the cache and at most 100,000 input tokens per call.");
  // Opening the page again keeps what was set and works it out again, as a price may have changed since.
  await open();
  assert.deepEqual(sent[3], sent[2]);
  assert.equal(get("what-if-share").value, "90");
  assert.equal(get("what-if-model").value, "claude-x");
});

test("the real share shows two decimals, and typing it back is no change to the share", async () => {
  let now = 0.98634;
  const { get, open, submit, type, sent, lead, notes } = setup(async (_days, change) => ({ ...(change.cacheShare === null && change.maxInput === null ? NOW : LESS), cacheShareNow: now }));
  const shown = () => get("what-if-share-now").textContent.match(/is (.*)%\.$/)[1];
  await open();
  assert.equal(shown(), "98.63");
  type("what-if-share", "98.63");
  await submit();
  assert.equal(sent.at(-1).cacheShare, null);
  assert.equal(lead(), "That is your real share, so nothing is changed.");
  // With an input limit only the limit is a change.
  type("what-if-input", "100000");
  await submit();
  assert.deepEqual([sent.at(-1).cacheShare, sent.at(-1).maxInput], [null, 100000]);
  assert.equal(notes()[0], "The change: at most 100,000 input tokens per call.");
  type("what-if-share", "98.64");
  await submit();
  assert.ok(Math.abs(sent.at(-1).cacheShare - 0.9864) < 1e-12);
  // Only an exact 0 or 100 reads as one.
  for (const [share, text] of [[0.999999, "99.99"], [1, "100"], [0.000001, "0.01"], [0, "0"], [0.5, "50"]]) {
    now = share;
    await submit();
    assert.equal(shown(), text);
  }
});

test("a changed field clears the old result, and a run in flight cannot bring one back", async () => {
  const pending = [];
  const { get, open, submit, type, choose } = setup(() => new Promise(done => pending.push(done)));
  const drawn = () => get("what-if-result").children.length;
  await open();
  pending[0](NOW);
  await settle();
  assert.ok(drawn());
  type("what-if-share", "80");
  assert.equal(drawn(), 0);
  await submit();
  type("what-if-share", "85");
  pending[1](LESS);
  await settle();
  assert.equal(drawn(), 0);
  // A ready choice clears it too, until its own answer comes.
  await submit();
  pending[2](LESS);
  await settle();
  assert.ok(drawn());
  await choose("what-if-share", "50");
  assert.equal(drawn(), 0);
  pending[3](LESS);
  await settle();
  assert.ok(drawn());
});

test("a dearer change, no difference, calls left out, a typed price and no cache price are each said", async () => {
  let found = { ...NOW, days: 1, changed: 70.555, difference: 2.055, percent: 3, snapshots: 1, incomplete: 12, custom: true, noCachePrice: true, cacheLowered: true };
  const { open, submit, type, lead, notes } = setup(async () => found);
  await open();
  type("what-if-share", "10");
  await submit();
  assert.match(lead(), /^That would have cost \$2\.0[56] more, 3% up\.$/);
  assert.match(notes()[1], /in the last 24 hours are priced/);
  assert.match(notes()[2], /^Uses the price you typed for this model\./);
  assert.equal(notes()[3], "No lower price for cached tokens is known, so they pay the full input price.");
  assert.equal(notes()[4], "This share is below your real one, so the tokens no longer read from the cache pay the full input price.");
  assert.equal(notes()[5], "Left out: 1 session total and 12 calls without full token counts.");
  type("what-if-input", "5000");
  await submit();
  assert.equal(notes()[4], "This share is below the share these calls have after the input limit, so the tokens no longer read from the cache pay the full input price.");
  type("what-if-input", "");
  found = { ...found, listed: false };
  await submit();
  assert.equal(notes()[2], "Uses the price you typed for this model.");
  found = { ...found, custom: false };
  await submit();
  assert.equal(notes()[2], "This model has left the price list, so its last published price is used.");
  // Nothing can be a share of $0.
  found = { ...NOW, baseline: 0, changed: 1.35, difference: 1.35, percent: null };
  await submit();
  assert.equal(lead(), "That would have cost $1.35 more.");
  // The last digits of two sums are not a difference.
  found = { ...NOW, changed: 68.5 + 1e-13, difference: 1e-13, percent: 1e-13 };
  await submit();
  assert.equal(lead(), "That would have cost the same.");
});

test("no calls and no price each give a reason and no figure", async () => {
  let found = { ...NOW, ...UNKNOWN, model: null, calls: 0, incomplete: 2, cacheShareNow: null, reason: "No calls with full token counts in this range." };
  const { get, open, submit } = setup(async () => found);
  const lines = () => get("what-if-result").children.map(line => line.textContent);
  await open();
  assert.deepEqual(lines(), ["No calls with full token counts in this range.", "Left out: 2 calls without full token counts."]);
  assert.equal(get("what-if-share-now").textContent, "There is no share to show for the last 30 days.");
  assert.equal(get("what-if-model").value, "");
  found = { ...NOW, ...UNKNOWN, model: "mystery", reason: "There is no known price for mystery. You can add one in Sources and settings." };
  await submit();
  assert.equal(get("what-if-model").value, "mystery");
  assert.deepEqual(lines(), ["There is no known price for mystery. You can add one in Sources and settings."]);
});

test("text that is not a number reaches main as one, and its error shows in the card", async () => {
  const { get, open, submit, lead } = setup(async (_days, { cacheShare }) => {
    if (Number.isNaN(cacheShare)) throw new Error("Error invoking remote method 'harbor:what-if': Error: Type it again.");
    return NOW;
  });
  await open();
  get("what-if-share").validity = { badInput: true };
  await submit();
  assert.equal(lead(), "Type it again.");
});

test("an older answer that ends late never draws over a newer one", async () => {
  const pending = [];
  const { get, open, submit } = setup(() => new Promise(done => pending.push(done)));
  await open();
  await submit();
  pending[1]({ ...NOW, model: "newer" });
  await settle();
  pending[0]({ ...NOW, model: "older" });
  await settle();
  assert.equal(get("what-if-model").value, "newer");
});
