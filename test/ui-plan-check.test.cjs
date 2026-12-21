"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { page, APP } = require("./page.cjs");
const { unedited } = require("../desktop/preflight.cjs");

const START = { model: "claude-x", calls: 12, input: 5000, cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: { low: 10, middle: 200, high: 700 } };
const FOUND = { status: "estimated", model: "claude-x", calls: 12, inputTokens: 60000, low: 1, middle: 2, high: 3, fetchedAt: "2026-12-02", custom: false, assumptions: [], reason: null };
const RELAY = { id: "relay:script", kind: "relay", client: "script" };
const PLAN = { id: "plan:claude::5 hour", kind: "plan", source: "claude", seat: null, name: "5 hour", percent: 40, resetsAt: "2030-01-05T15:00:00.000Z", fresh: true };
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

function setup({ start = START, run = async () => FOUND, check }) {
  const stub = page();
  const sent = [];
  for (const id of ["calls", "input", "cached", "cache-write", "cache-write-1h", "low", "middle", "high"]) stub.get("estimate-" + id).validity = {};
  stub.harbor.estimateStart = async () => ({ days: 30, tool: start && "claude-code", start: start && { ...start, models: [start.model], recorded: { cost: 2, other: 0, unnamed: 0, unpriced: 0 }, subagents: null } });
  stub.harbor.estimateRun = async request => ({ ...await run(request), usual: unedited(request, start) });
  stub.harbor.runCheck = (request, target) => { sent.push([JSON.parse(JSON.stringify(request)), target]); return check(request, target); };
  // refresh is what a change in main starts. render has little to draw here, and the check does not wait for it.
  let changed;
  stub.harbor.onChange = fn => { changed = fn; };
  vm.runInNewContext(APP + "\n;globalThis.app.route = route;", stub.window, { filename: "app.js" });
  const now = { accounts: [], settings: { compareModelOptions: ["claude-x"], compareModelProviders: {} } };
  stub.window.app.state = now;
  const open = async () => { stub.window.location.hash = "#planner"; stub.window.app.route(false); await settle(); };
  const submit = async () => { stub.get("estimate-form").listeners.submit[0]({ preventDefault() {} }); await settle(); };
  const pick = async id => { stub.get("check-target").value = id; stub.get("check-target").listeners.change[0](); await settle(); };
  const edit = () => { for (const listener of stub.get("estimate-form").listeners.input) listener(); };
  const lines = () => stub.get("check-result").children.map(line => line.textContent);
  const change = async () => { stub.harbor.state = async () => now; await changed(); await settle(); };
  return { ...stub, sent, open, submit, pick, edit, change, lines };
}
const fits = async () => ({ targets: [RELAY], target: RELAY, answer: "fits", reasons: ["Within it."] });

test("the check is its own card right after the estimate, with a labelled picker", () => {
  const html = readFileSync(join(__dirname, "../desktop/index.html"), "utf8");
  assert.ok(html.indexOf('id="estimate-result"') < html.indexOf('<section class="card" aria-labelledby="check-title">'));
  assert.match(html, /<label class="field">Where will it run\?<span class="select"><select id="check-target">/);
  assert.match(html, /<div id="check-result" class="plan-result" aria-live="polite">/);
  assert.match(html, /plan-estimate\.js" defer><\/script>\s*(?:<script src="plan-[\w-]+\.js" defer><\/script>\s*)*<script src="plan-check\.js" defer><\/script>\s*(?:<script src="plan-[\w-]+\.js" defer><\/script>\s*)*<script src="app\.js"/);
});

test("one target is checked without asking, and the window sends only the counts", async () => {
  const { get, open, sent, lines } = setup({ check: fits });
  await open();
  assert.deepEqual(sent, [[START, null]]);
  assert.equal(get("check-form").hidden, true);
  assert.deepEqual(lines(), ["Fits", "script through the relay.", "Within it."]);
});

test("several targets wait for a pick, which a new estimate keeps", async () => {
  const check = async (_request, id) => { const target = [RELAY, PLAN].find(item => item.id === id) ?? null; return { targets: [RELAY, PLAN], target, ...(target && { answer: "unknown", reasons: ["Why."] }) }; };
  const { get, open, submit, pick, sent, lines } = setup({ check });
  await open();
  assert.equal(get("check-form").hidden, false);
  assert.deepEqual(get("check-target").children.map(option => option.textContent), ["Choose where it will run", "script through the relay", "Claude Code · This computer · 5 hour limit"]);
  assert.deepEqual(lines(), ["Choose where it will run to see if it fits."]);
  await pick(PLAN.id);
  assert.equal(lines()[0], "Unknown");
  assert.match(lines()[1], /^Claude Code · This computer · 5 hour limit\. It resets .+\.$/);
  await submit();
  assert.equal(sent.at(-1)[1], PLAN.id);
  assert.equal(get("check-target").value, PLAN.id);
});

test("with nothing to check against, one line says how to get it", async () => {
  const { open, lines } = setup({ check: async () => ({ targets: [], target: null }) });
  await open();
  assert.equal(lines().length, 1);
  assert.match(lines()[0], /through the relay in Budgets/);
});

test("without an estimate there is no check", async () => {
  const { open, sent, lines } = setup({ start: null, check: fits });
  await open();
  assert.equal(sent.length, 0);
  assert.deepEqual(lines(), ["Estimate the cost above to check this run."]);
});

test("an old answer never sits under a new estimate", async () => {
  const waiting = [];
  let fail = false;
  let slow = false;
  const { open, submit, lines } = setup({ run: async () => { if (fail) throw new Error("Type it again."); return FOUND; },
    check: () => slow ? new Promise(done => waiting.push(done)) : fits() });
  await open();
  assert.equal(lines()[0], "Fits");
  slow = true;
  await submit();
  assert.deepEqual(lines(), [], "the old answer goes before the new one is known");
  await submit();
  waiting[1]({ targets: [RELAY], target: RELAY, answer: "may not fit", reasons: [] });
  await settle();
  waiting[0](await fits());
  await settle();
  assert.equal(lines()[0], "May not fit");
  fail = true;
  await submit();
  assert.deepEqual(lines(), ["Estimate the cost above to check this run."]);
});

test("an edited form clears the check until the cost is estimated again", async () => {
  const waiting = [];
  let slow = false;
  const { get, open, submit, edit, lines, sent } = setup({ check: fits, run: () => slow ? new Promise(done => waiting.push(done)) : Promise.resolve(FOUND) });
  await open();
  assert.equal(lines()[0], "Fits");
  edit();
  assert.deepEqual(lines(), ["Estimate the cost above to check this run."]);
  assert.equal(get("check-form").hidden, true);
  await submit();
  assert.equal(lines()[0], "Fits");
  // Edited while the estimate was worked out, so that estimate is already about older numbers.
  slow = true;
  await submit();
  const checks = sent.length;
  edit();
  waiting[0](FOUND);
  await settle();
  assert.equal(sent.length, checks);
  assert.deepEqual(lines(), ["Estimate the cost above to check this run."]);
});

test("an estimate still pending when the page reopens to an empty form leaves no answer behind", async () => {
  const waiting = [];
  let slow = false;
  const { harbor, open, submit, lines, get } = setup({ check: fits, run: () => slow ? new Promise(done => waiting.push(done)) : Promise.resolve(FOUND) });
  await open();
  slow = true;
  await submit();
  let answer;
  harbor.estimateStart = () => new Promise(done => { answer = done; });
  await open();
  waiting[0](FOUND);
  await settle();
  answer({ days: 30, tool: null, start: null });
  await settle();
  assert.equal(get("estimate-result").children.length, 0);
  assert.deepEqual(lines(), ["Estimate the cost above to check this run."]);
});

test("opening the page again checks only the numbers in the form", async () => {
  const { get, open, edit, sent } = setup({ check: fits });
  await open();
  get("estimate-calls").value = "900";
  edit();
  await open();
  assert.deepEqual(sent.map(([request]) => request.calls), [12, 900]);
});

test("a pick that is gone is named as gone and asks again, even with one target left", async () => {
  let left = [RELAY, PLAN];
  const check = async (_request, id) => { const target = left.find(item => item.id === id) ?? null; return { targets: left, target, gone: Boolean(id && !target), ...(target && { answer: "unknown", reasons: [] }) }; };
  const { get, open, submit, pick, lines } = setup({ check });
  await open();
  await pick(PLAN.id);
  for (left of [[RELAY], []]) {
    await submit();
    assert.equal(lines()[0], "What you picked is no longer there.");
    assert.equal(get("check-form").hidden, !left.length);
    assert.equal(get("check-target").value, "");
  }
  left = [RELAY];
  await submit();
  await pick(RELAY.id);
  assert.equal(lines()[0], "Unknown");
});

test("the card says which calls may be missing from the count", () => {
  assert.match(readFileSync(join(__dirname, "../desktop/index.html"), "utf8"), /Calls that were cut off, and calls still running, may not be fully counted\./);
});

test("a check that fails says so in words", async () => {
  const { open, lines } = setup({ check: async () => { throw new Error("Error invoking remote method 'harbor:run-check': Error: No luck."); } });
  await open();
  assert.deepEqual(lines(), ["No luck."]);
});

test("the window sends the check no word on who typed the numbers, as main compares them", async () => {
  const { open, submit, harbor } = setup({ check: fits });
  const extra = [];
  const answer = harbor.runCheck;
  harbor.runCheck = (request, target, ...rest) => { extra.push(rest.length); return answer(request, target); };
  await open();
  await submit();
  assert.deepEqual(extra, [0, 0]);
});

test("a second app keeps the answer that shows, for new data and for the next estimate", async () => {
  let all = [RELAY];
  const check = async (_request, id) => {
    const target = (id ? all.find(item => item.id === id) : all.length === 1 ? all[0] : null) ?? null;
    return { targets: all, target, gone: Boolean(id && !target), ...(target && { answer: "fits", reasons: [] }) };
  };
  const { get, open, submit, change, lines } = setup({ check });
  await open();
  assert.equal(get("check-form").hidden, true);
  all = [RELAY, PLAN];
  await change();
  assert.deepEqual(lines(), ["Fits", "script through the relay."]);
  assert.deepEqual([get("check-form").hidden, get("check-target").value], [false, RELAY.id]);
  await submit();
  assert.equal(lines()[0], "Fits", "the list shows it as chosen, so it is");
  // One that nobody picked is not called a pick when it goes.
  all = [RELAY];
  const lone = setup({ check });
  await lone.open();
  all = [PLAN];
  await lone.change();
  assert.deepEqual(lone.lines(), ["Choose where it will run to see if it fits."]);
});

test("new data checks the same run again, only while the page and an answer show", async () => {
  let reply = fits;
  let estimates = 0;
  const { get, window, open, edit, change, sent, lines } = setup({ check: (...args) => reply(...args), run: async () => { estimates++; return FOUND; } });
  await change();
  assert.equal(sent.length, 0, "nothing is checked before the page opens");
  await open();
  const before = [...get("check-result").children];
  const options = [...get("check-target").children];
  await change();
  assert.deepEqual([sent.length, estimates], [2, 1], "the check runs again and the estimate does not");
  before.forEach((line, i) => assert.equal(get("check-result").children[i], line, "an unchanged answer is not drawn again"));
  options.forEach((option, i) => assert.equal(get("check-target").children[i], option, "nor is the list"));
  reply = async () => ({ targets: [RELAY], target: RELAY, answer: "may not fit", reasons: ["More than it."] });
  await change();
  assert.deepEqual(lines(), ["May not fit", "script through the relay.", "More than it."]);
  assert.equal(get("check-result").children[1], before[1], "a line that stayed the same is left alone");
  window.location.hash = "#overview";
  window.app.route(false);
  await change();
  assert.equal(sent.length, 3);
  await open();
  edit();
  const checks = sent.length;
  await change();
  assert.equal(sent.length, checks, "an edited form has no answer to check again");
});

test("a second look that ends after an edit or a new pick is dropped", async () => {
  const waiting = [];
  let slow = false;
  const { open, edit, change, lines } = setup({ check: () => slow ? new Promise(done => waiting.push(done)) : fits() });
  await open();
  slow = true;
  await change();
  assert.equal(lines()[0], "Fits", "the answer stays while the second look runs");
  edit();
  waiting[0](await fits());
  await settle();
  assert.deepEqual(lines(), ["Estimate the cost above to check this run."]);
});
