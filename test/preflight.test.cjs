"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { openLedger } = require("../desktop/ledger.cjs");
const { preflight, runCheck } = require("../desktop/preflight.cjs");

const estimate = high => ({ status: "estimated", low: 0, middle: high / 2, high, reason: null });
const relay = values => ({ kind: "relay", client: "codex", cap: 10, spent: 4, unpriced: 0, uncounted: 0, ...values });
const plan = values => ({ kind: "plan", source: "claude", name: "5 hour", percent: 40, resetsAt: "2026-12-21T15:00:00.000Z", fresh: true, ...values });

test("a run under what is left of the cap fits, judged by the high end", () => {
  assert.deepEqual(preflight(estimate(5), relay()),
    { answer: "fits", reasons: ["The high estimate of $5.00 is within the $6.00 left of the $10.00 daily limit for codex."] });
  assert.equal(preflight({ ...estimate(7), middle: 1 }, relay()).answer, "may not fit");
});

test("a run of exactly what is left fits, without float errors", () => {
  assert.equal(preflight(estimate(6), relay()).answer, "fits");
  assert.equal(preflight(estimate(0.2), relay({ cap: 0.3, spent: 0.1 })).answer, "fits");
  assert.equal(preflight(estimate(6.0001), relay()).answer, "may not fit");
});

test("a run over what is left may not fit, with or without unpriced calls", () => {
  const over = { answer: "may not fit", reasons: ["The high estimate of $7.00 is more than the $6.00 left of the $10.00 daily limit for codex."] };
  assert.deepEqual(preflight(estimate(7), relay()), over);
  assert.deepEqual(preflight(estimate(7), relay({ unpriced: 2 })), over);
});

test("an app at or over its cap may not fit, even for a free run", () => {
  for (const spent of [10, 12]) assert.equal(preflight(estimate(0), relay({ spent })).answer, "may not fit");
  assert.deepEqual(preflight(estimate(1), relay({ spent: 12 })).reasons,
    ["codex has already spent $12.00 of its $10.00 daily limit in the last 24 hours."]);
});

test("no cap set is unknown", () => {
  assert.deepEqual(preflight(estimate(1), relay({ cap: null })), { answer: "unknown", reasons: ["codex has no daily limit set."] });
});

test("calls without a price make a run inside the cap unknown", () => {
  for (const [unpriced, words] of [[1, "1 call in the last 24 hours has no price"], [3, "3 calls in the last 24 hours have no price"]]) {
    const result = preflight(estimate(1), relay({ unpriced }));
    assert.equal(result.answer, "unknown");
    assert.match(result.reasons[1], new RegExp(words));
  }
});

test("an unavailable estimate is unknown and keeps its reason", () => {
  const missing = { status: "unavailable", low: null, middle: null, high: null, reason: "mystery has no known price." };
  assert.deepEqual(preflight(missing, relay()), { answer: "unknown", reasons: ["mystery has no known price."] });
});

test("a fresh plan reading at 100% may not fit, with or without an estimate", () => {
  for (const value of [estimate(1), null]) {
    assert.deepEqual(preflight(value, plan({ percent: 100 })), { answer: "may not fit", reasons: ["The 5 hour limit is 100% used."] });
  }
});

test("a fresh plan reading below 100% is unknown and shown", () => {
  const result = preflight(estimate(1), plan());
  assert.equal(result.answer, "unknown");
  assert.equal(result.reasons[0], "The 5 hour limit is 40% used.");
  assert.match(result.reasons[1], /size in dollars is not published/);
  assert.deepEqual(preflight(estimate(1), plan({ percent: 99.7 })).reasons[0], "The 5 hour limit is 99% used.");
});

test("an old plan reading is unknown, even at 100%", () => {
  for (const percent of [40, 100]) {
    const result = preflight(estimate(1), plan({ percent, fresh: false }));
    assert.equal(result.answer, "unknown");
    assert.match(result.reasons[0], new RegExp(`${percent}% used, but it is old`));
    assert.match(result.reasons[1], /size in dollars is not published/);
  }
});

test("a missing number never gives fits", () => {
  for (const bad of [undefined, null, NaN]) {
    for (const key of ["cap", "spent", "unpriced", "uncounted"]) assert.equal(preflight(estimate(1), relay({ [key]: bad })).answer, "unknown", `${key} ${bad}`);
    assert.equal(preflight({ ...estimate(1), high: bad }, relay()).answer, "unknown");
    assert.equal(preflight(estimate(1), plan({ percent: bad })).answer, "unknown");
    assert.equal(preflight(bad, relay()).answer, "unknown");
    assert.equal(preflight(estimate(1), bad).answer, "unknown");
  }
  assert.equal(preflight(estimate(1), plan({ percent: 100, fresh: undefined })).answer, "unknown");
});

test("calls without token counts make a run inside the cap unknown and are counted", () => {
  const result = preflight(estimate(1), relay({ unpriced: 1, uncounted: 2 }));
  assert.equal(result.answer, "unknown");
  assert.deepEqual(result.reasons.slice(1), ["1 call in the last 24 hours has no price, so less may be left.",
    "2 calls in the last 24 hours have no token count, so less may be left."]);
});

const NOW = new Date("2026-12-21T12:00:00.000Z");
function openTest(t) {
  const dir = mkdtempSync(join(tmpdir(), "preflight-"));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  return ledger;
}
const call = values => ({ source: "relay", at: "2026-12-21T11:00:00.000Z", provider: "openai", model: "m", client: "app", endpoint: "/v1/responses", status: 200,
  input: null, output: null, ...values });

test("only relay calls that may have cost money count as missing their token counts", t => {
  const ledger = openTest(t);
  ledger.setCap("app", 10);
  const missing = () => ledger.relayApps(NOW)[0].uncounted;
  ledger.insert([call({ status: 429 }), call({ status: 400 }), call({ status: 500 }), call({ endpoint: "/v1/models" }), call({ endpoint: "/anthropic/v1/models/x" }),
    call({ endpoint: "/anthropic/v1/messages/count_tokens" }), call({ at: "2026-12-20T11:00:00.000Z" }), call({ client: "other" }), call({ input: 5, output: 1 })]);
  assert.equal(missing(), 0);
  ledger.insert([call(), call({ status: 499 }), call({ status: 502 }), call({ status: 504 }), call({ status: 524 }), call({ endpoint: "/v1/images/generations" })]);
  assert.equal(missing(), 6);
  assert.equal(ledger.budget("app", NOW).unpriced, 1, "budget still counts only calls with token counts");
});

test("a single target is picked, several wait for a pick, and none leaves nothing to check", t => {
  const ledger = openTest(t);
  assert.deepEqual(runCheck(estimate(1), null, ledger, { now: NOW }), { targets: [], target: null, gone: false });
  ledger.setCap("app", 10);
  const one = runCheck(estimate(1), null, ledger, { now: NOW });
  assert.deepEqual([one.target.client, one.answer], ["app", "fits"]);
  ledger.insert([call({ client: "free", status: 429 })]);
  const two = runCheck(estimate(1), null, ledger, { now: NOW });
  assert.deepEqual([two.targets.length, two.target, two.answer], [2, null, undefined]);
  assert.deepEqual(runCheck(estimate(1), "relay:free", ledger, { now: NOW }).reasons, ["free has no daily limit set."]);
});

test("a pick that is gone is said to be gone, and a lone target never stands in for it", t => {
  const ledger = openTest(t);
  ledger.setCap("app", 10);
  const result = runCheck(estimate(1), "plan:codex::5 hour", ledger, { now: NOW });
  assert.deepEqual([result.target, result.gone, result.answer, result.targets.length], [null, true, undefined, 1]);
  assert.equal(runCheck(estimate(1), "relay:app", ledger, { now: NOW }).gone, false);
});

test("a relay that is paused or not running makes relay targets unknown with that reason, and leaves plans alone", t => {
  const ledger = openTest(t);
  ledger.setCap("app", 10);
  ledger.commitImport({ limits: { codex: { at: NOW.toISOString(), primary: { used_percent: 100, window_minutes: 300, resets_at: (NOW.getTime() + 3600000) / 1000 } } } });
  for (const high of [1, 20]) {
    const result = runCheck(estimate(high), "relay:app", ledger, { now: NOW, relayOff: "The relay is paused." });
    assert.deepEqual([result.answer, result.reasons], ["unknown", ["The relay is paused."]]);
  }
  const plan = runCheck(estimate(1), null, ledger, { now: NOW, relayOff: "The relay is paused." }).targets.find(item => item.kind === "plan");
  assert.equal(runCheck(estimate(1), plan.id, ledger, { now: NOW, relayOff: "The relay is paused." }).answer, "may not fit");
});

test("amounts that round alike show enough decimals to tell them apart", () => {
  for (const [high, spent, words] of [[6.004, 4, "$6.004 is more than the $6.00 left"], [6.00004, 4, "$6.00004 is more than the $6.00 left"],
    [0.00002, 9.99999, "$0.00002 is more than the $0.00001 left"], [7, 4, "$7.00 is more than the $6.00 left"]]) {
    const result = preflight(estimate(high), relay({ spent }));
    assert.equal(result.answer, "may not fit");
    assert.ok(result.reasons[0].includes(words), result.reasons[0]);
  }
});

test("each live plan window is a target, and more use after its reading makes it old", t => {
  const ledger = openTest(t);
  const read = NOW.getTime() - 3600000;
  const window = (used, minutes, hours) => ({ used_percent: used, window_minutes: minutes, resets_at: (NOW.getTime() + hours * 3600000) / 1000 });
  ledger.commitImport({ limits: { codex: { at: new Date(read).toISOString(), primary: window(100, 300, 2), secondary: window(30, 10080, 90) } } });
  const { targets } = runCheck(estimate(1), null, ledger, { now: NOW });
  assert.deepEqual(targets.map(item => [item.kind, item.source, item.percent, item.fresh]), [["plan", "codex", 100, true], ["plan", "codex", 30, true]]);
  assert.equal(targets[0].resetsAt, "2026-12-21T14:00:00.000Z");
  assert.equal(runCheck(estimate(1), targets[0].id, ledger, { now: NOW }).answer, "may not fit");
  ledger.insert([call({ source: "codex", client: null, endpoint: "codex", at: new Date(read + 1800000).toISOString(), input: 5, output: 1 })]);
  const later = runCheck(estimate(1), targets[0].id, ledger, { now: NOW });
  assert.deepEqual([later.target.fresh, later.answer], [false, "unknown"]);
});

const START = { model: "m", calls: 12, input: 5000, cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: { low: 10, middle: 200, high: 700 }, models: ["m"] };
const usual = (subagents, request = {}) => ({ now: NOW, start: { ...START, subagents }, request: { ...START, ...request } });

test("the usual session's subagents count towards the run, and both parts are named", t => {
  const ledger = openTest(t);
  ledger.setCap("app", 3);
  const check = (high, options) => runCheck(estimate(high), null, ledger, options);
  const over = check(1.26, usual({ calls: 9, cost: 6.3, unpriced: 0 }));
  assert.deepEqual([over.answer, over.reasons], ["may not fit",
    ["The high estimate of $1.26, plus $6.30 for the subagents in your usual session, is more than the $3.00 left of the $3.00 daily limit for app."]]);
  const within = check(1.26, usual({ calls: 9, cost: 1, unpriced: 0 }));
  assert.deepEqual([within.answer, within.reasons], ["fits",
    ["The high estimate of $1.26, plus $1.00 for the subagents in your usual session, is within the $3.00 left of the $3.00 daily limit for app."]]);
  assert.deepEqual(check(1.26, usual(null)).reasons, ["The high estimate of $1.26 is within the $3.00 left of the $3.00 daily limit for app."]);
});

test("subagent calls without a price are unknown, unless the rest is already over", t => {
  const ledger = openTest(t);
  ledger.setCap("app", 3);
  const none = runCheck(estimate(1), null, ledger, usual({ calls: 1, cost: null, unpriced: 1 }));
  assert.equal(none.answer, "unknown");
  assert.deepEqual(none.reasons, ["The high estimate of $1.00 is within the $3.00 left of the $3.00 daily limit for app.",
    "1 subagent call in your usual session has no price, so the run may cost more."]);
  assert.equal(runCheck(estimate(1), null, ledger, usual({ calls: 5, cost: 1, unpriced: 2 })).answer, "unknown");
  assert.equal(runCheck(estimate(1), null, ledger, usual({ calls: 5, cost: 2.5, unpriced: 2 })).answer, "may not fit");
});

test("edited numbers are compared on their own, and the check says subagents are not included", t => {
  const ledger = openTest(t);
  ledger.setCap("app", 3);
  const line = "These are your own numbers, so subagents are not included.";
  const agents = { calls: 9, cost: 6.3, unpriced: 0 };
  for (const request of [{ calls: 13 }, { model: "other" }, { cacheWrite1h: 1 }, { output: { ...START.output, high: 701 } }]) {
    const result = runCheck(estimate(1.26), null, ledger, usual(agents, request));
    assert.deepEqual([result.answer, result.reasons], ["fits", ["The high estimate of $1.26 is within the $3.00 left of the $3.00 daily limit for app.", line]]);
  }
  assert.deepEqual(runCheck(estimate(4), null, ledger, usual(agents, { calls: 13 })).reasons.at(-1), line);
  assert.equal(runCheck(estimate(1), null, ledger, { now: NOW, start: null, request: START }).reasons.at(-1), line);
});

test("named parts always add up to the answer they come with", () => {
  const amounts = text => text.match(/\$[\d.,]+\d/g).slice(0, 3).map(value => Number(value.slice(1)));
  for (const [high, cost, left, answer] of [[1.264, 6.304, 7.565, "may not fit"], [1.256, 6.296, 7.553, "fits"]]) {
    const result = preflight(estimate(high), relay({ cap: left, spent: 0 }), { calls: 1, cost, unpriced: 0 });
    const [a, b, room] = amounts(result.reasons[0]);
    assert.equal(result.answer, answer);
    assert.equal(a + b > room + 1e-9, answer === "may not fit", result.reasons[0]);
  }
});

// What the usual session's main agent was recorded to cost, with what its subagents added.
const real = (recorded, subagents = null, request = {}) => {
  const options = usual(subagents, request);
  options.start.recorded = { other: 0, unnamed: 0, unpriced: 0, ...recorded };
  return options;
};

test("a usual session recorded above the high estimate is compared at what it really cost", t => {
  const ledger = openTest(t);
  for (const [name, limit, high, cost] of [["tier", 0.22, 0.1, 0.33], ["mixed", 1.84, 1.59, 2.1], ["fast", 1.1, 0.76, 1.44]]) {
    ledger.setCap("app", limit);
    const result = runCheck(estimate(high), null, ledger, real({ cost }));
    assert.equal(result.answer, "may not fit", name);
    assert.match(result.reasons[0], new RegExp(`^The \\$${cost.toFixed(2)} recorded for the main agent in your usual session is more than the \\$${limit.toFixed(2)} left of`));
  }
  assert.match(runCheck(estimate(1), null, ledger, real({ cost: 0.5 })).reasons[0], /^The high estimate of \$1\.00 is within/, "the larger figure counts");
});

test("subagents are added once to the recorded main agent, and an edited form uses neither", t => {
  const ledger = openTest(t);
  ledger.setCap("app", 3);
  const agents = { calls: 9, cost: 0.9, unpriced: 0 };
  const within = runCheck(estimate(1), null, ledger, real({ cost: 2 }, agents));
  assert.deepEqual([within.answer, within.reasons], ["fits",
    ["The $2.00 recorded for the main agent in your usual session, plus $0.90 for its subagents, is within the $3.00 left of the $3.00 daily limit for app."]]);
  assert.equal(runCheck(estimate(1), null, ledger, real({ cost: 2.2 }, agents)).answer, "may not fit");
  const edited = runCheck(estimate(1), null, ledger, real({ cost: 50 }, agents, { calls: 13 }));
  assert.equal(edited.answer, "fits");
  assert.match(edited.reasons[0], /^The high estimate of \$1\.00 is within/);
});

test("main agent calls without a price are unknown, unless the known part is already over", t => {
  const ledger = openTest(t);
  ledger.setCap("app", 3);
  const none = { status: "unavailable", low: null, middle: null, high: null, reason: "No price for this model." };
  const partly = runCheck(estimate(1), null, ledger, real({ cost: 0.5, unpriced: 2 }));
  assert.deepEqual([partly.answer, partly.reasons[1]], ["unknown", "2 main agent calls in your usual session have no price, so the run may cost more."]);
  assert.equal(runCheck(estimate(1), null, ledger, real({ cost: 4, unpriced: 1 })).answer, "may not fit");
  // The estimate itself has no price here, so only what was recorded is known.
  assert.deepEqual(runCheck(none, null, ledger, real({ cost: 0.5, unpriced: 5 })).reasons,
    ["No price for this model.", "5 main agent calls in your usual session have no price, so the run may cost more."]);
  assert.equal(runCheck(none, null, ledger, real({ cost: 4, unpriced: 5 })).answer, "may not fit");
  const agents = runCheck(none, null, ledger, real({ cost: null, unpriced: 5 }, { calls: 1, cost: 6, unpriced: 0 }));
  assert.equal(agents.answer, "may not fit");
  assert.match(agents.reasons[0], /^The \$6\.00 recorded for the subagents in your usual session is more than/);
  assert.equal(runCheck(none, null, ledger, real({ cost: null, unpriced: 5 })).answer, "unknown");
});
