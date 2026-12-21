"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPricer, loadCatalog } = require("../desktop/pricing.cjs");
const { estimate, usualTool } = require("../desktop/estimate.cjs");
const { forecast, startingStages } = require("../desktop/workload.cjs");

// USD per 1M tokens. Round made-up prices, so every expected figure below can be checked by hand.
const catalog = { fetchedAt: "2026-12-02", models: {
  plain: { input: 2, output: 10, cacheRead: 0.5 },
  tiered: { input: 1, output: 10, cacheRead: 0.1, tiers: [{ above: 1000, input: 3, output: 20, cacheRead: 0.3 }] },
  writes: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, cacheWrite1h: 4 },
  "tiny-free": { input: 0, output: 0 },
} };
const price = createPricer({ catalog });
const prices = { price, catalog };
const stage = over => ({ name: "Work", model: "plain", calls: 1, repeats: 1, input: 1000, growth: 0, output: 100, cacheShare: 0, retry: null, ...over });
const run = (...stages) => forecast(stages.map(stage), { price, catalog });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test("60 cases of 6 turns with 12 calls each is 4,320 calls and 12.96 million input tokens", () => {
  const result = run({ calls: 12, repeats: 360, input: 3000 });
  assert.equal(result.status, "estimated");
  assert.equal(result.calls, 4320);
  assert.equal(result.inputTokens, 12960000);
  // 12.96M in at $2 is $25.92, and 432,000 out at $10 is $4.32.
  near(result.expected, 30.24);
  near(result.worst, 30.24);
  assert.equal(result.source, "LiteLLM");
  assert.equal(result.fetchedAt, "2026-12-02");
  assert.ok(result.assumptions.includes("This is an estimate, not a bill."));
});

test("history grows with each call and starts again on each repeat", () => {
  // 1,000 + 1,500 + 2,000 + 2,500 is 7,000 in, twice is 14,000: $0.028. 800 out is $0.008.
  const result = run({ calls: 4, repeats: 2, growth: 500 });
  assert.equal(result.inputTokens, 14000);
  assert.equal(result.calls, 8);
  near(result.expected, 0.036);
});

test("history growth that crosses a price tier halfway prices each call in its own tier", () => {
  // 800 and 1,000 stay at $1 in and $10 out. 1,200 and 1,400 pay $3 in and $20 out.
  // 1,800 x 1 + 200 x 10 + 2,600 x 3 + 200 x 20 = 1,800 + 2,000 + 7,800 + 4,000 = 15,600 per 1M.
  near(run({ model: "tiered", calls: 4, input: 800, growth: 200 }).expected, 0.0156);
});

test("the cached part is rounded down for each call", () => {
  // 1,001 x 0.5 is 500 cached and 501 new: 250 + 1,002 + 1,000 = 2,252 per 1M.
  near(run({ input: 1001, cacheShare: 0.5 }).expected, 0.002252);
});

test("a cache share of 0 and of 1", () => {
  // All new: 2,000 + 1,000. All cached: 500 + 1,000.
  near(run({ cacheShare: 0 }).expected, 0.003);
  near(run({ cacheShare: 1 }).expected, 0.0015);
});

test("both kinds of cache write are priced", () => {
  // Of 10,000 in: 5,000 cached x 0.2, 1,000 for 1 hour x 4, 2,000 for 5 minutes x 2.5, 2,000 new x 2, and 100 out x 10.
  // 1,000 + 4,000 + 5,000 + 4,000 + 1,000 = 15,000 per 1M.
  near(run({ model: "writes", input: 10000, cacheShare: 0.5, cacheWriteShare: 0.3, cacheWrite1hShare: 0.1 }).expected, 0.015);
  // Everything saved for 1 hour: 40,000 + 1,000. Everything saved for 5 minutes: 25,000 + 1,000.
  near(run({ model: "writes", input: 10000, cacheWriteShare: 1, cacheWrite1hShare: 1 }).expected, 0.041);
  near(run({ model: "writes", input: 10000, cacheWriteShare: 1 }).expected, 0.026);
});

test("a capped retry has an expected and a worst cost", () => {
  // One call is $0.003. 1 + 0.5 + 0.25 is 1.75 attempts, and at worst 3.
  const result = run({ retry: { chance: 0.5, cap: 2 } });
  near(result.expected, 0.00525);
  near(result.worst, 0.009);
  assert.equal(result.stages[0].reason, null);
  assert.equal(result.calls, 1, "calls are the planned ones, before retries");
  assert.equal(result.inputTokens, 1000);
});

test("a retry chance of 0 and of 1 with a cap", () => {
  const never = run({ retry: { chance: 0, cap: 3 } });
  near(never.expected, 0.003);
  near(never.worst, 0.012);
  const always = run({ retry: { chance: 1, cap: 3 } });
  near(always.expected, 0.012);
  assert.equal(always.expected, always.worst);
  near(run({ retry: { chance: 1, cap: 0 } }).worst, 0.003);
});

test("an uncapped retry has no worst case and says so", () => {
  // 1 / (1 - 0.25) is 4/3 attempts of $0.003. The second stage is $0.003.
  const result = run({ name: "Loop", retry: { chance: 0.25, cap: null } }, {});
  near(result.stages[0].expected, 0.004);
  assert.equal(result.stages[0].worst, null);
  assert.equal(result.stages[0].reason, "Retries have no limit, so there is no worst case.");
  near(result.stages[1].worst, 0.003);
  near(result.expected, 0.007);
  assert.equal(result.worst, null);
  assert.equal(result.status, "estimated");
});

test("an unknown model leaves its stage and the totals without a cost", () => {
  const result = run({}, { name: "Other", model: "nobody-knows", calls: 3, growth: 10 });
  assert.equal(result.status, "unavailable");
  near(result.stages[0].expected, 0.003);
  assert.equal(result.stages[1].expected, null);
  assert.equal(result.stages[1].worst, null);
  assert.equal(result.stages[1].reason, "There is no known price for nobody-knows.");
  assert.equal(result.expected, null);
  assert.equal(result.worst, null);
  assert.equal(result.dominant, null);
  assert.equal(result.calls, 4);
  assert.equal(result.inputTokens, 4030);
});

test("a price the owner typed applies", () => {
  const typed = createPricer({ catalog, overrides: [{ model: "nobody-knows", input: 4, output: 20 }] });
  const result = forecast([stage(), stage({ model: "nobody-knows" })], { price: typed, catalog });
  near(result.stages[1].expected, 0.006);
  assert.equal(result.custom, true);
  assert.equal(forecast([stage()], { price: typed, catalog }).custom, false, "a typed price for another model was not used");
  assert.equal(run({}).custom, false);
  assert.equal(run({ model: "nobody-knows" }).custom, false);
});

test("names the stage that costs the most, and the order of stages does not change the total", () => {
  const small = { name: "Main agent" };
  const large = { name: "Subagents", calls: 5 };
  assert.equal(run(small, large).dominant, "Subagents");
  assert.equal(run(large, small).dominant, "Subagents");
  near(run(small, large).expected, 0.018);
  near(run(large, small).expected, 0.018);
  assert.equal(run({ model: "tiny-free" }).expected, 0);
  assert.equal(run({ model: "tiny-free" }).dominant, null, "no stage costs the most when nothing costs anything");
});

test("expected is never above worst", () => {
  for (const chance of [0, 0.001, 0.1, 1 / 3, 0.5, 0.9, 0.999999, 1 - Number.EPSILON / 2, 1]) {
    for (const cap of [0, 1, 2, 7, 1000, 1e9]) {
      const result = run({ calls: 7, repeats: 3, growth: 333, cacheShare: 0.7, retry: { chance, cap } }, { calls: 2 });
      assert.ok(result.expected <= result.worst, `chance ${chance}, cap ${cap}`);
      assert.ok(result.stages[0].expected <= result.stages[0].worst, `chance ${chance}, cap ${cap}`);
    }
  }
});

test("bad input is refused with a clear message", () => {
  for (const [over, message] of [
    [{ name: " " }, /name/], [{ model: "" }, /choose a model/], [{ calls: 0 }, /calls/], [{ calls: 1.5 }, /calls/], [{ calls: "3" }, /calls/],
    [{ repeats: 0 }, /repeats/], [{ input: -1 }, /input of the first call/], [{ input: NaN }, /input of the first call/], [{ growth: -1 }, /input each call adds/],
    [{ output: Infinity }, /output/], [{ cacheShare: 1.1 }, /cache/], [{ cacheShare: -0.1 }, /cache/], [{ cacheShare: null }, /cache/],
    [{ cacheWriteShare: -0.1 }, /saved to the cache/], [{ cacheWriteShare: 1.1 }, /saved to the cache/],
    [{ cacheShare: 0.7, cacheWriteShare: 0.4 }, /at most 100%/], [{ cacheWriteShare: 0.2, cacheWrite1hShare: 0.3 }, /1 hour/],
    [{ retry: { chance: 2, cap: 1 } }, /retry chance/], [{ retry: { cap: 1 } }, /retry chance/],
    [{ retry: { chance: 0.5, cap: -1 } }, /most retries/], [{ retry: { chance: 1, cap: null } }, /needs a limit/],
    [{ input: Number.MAX_SAFE_INTEGER, calls: 2 }, /too many input tokens/],
  ]) assert.throws(() => run(over), message, JSON.stringify(over));
  assert.throws(() => run({ input: Number.MAX_SAFE_INTEGER }, {}), /too many input tokens/);
  for (const stages of [[], null, [null]]) assert.throws(() => forecast(stages, { price, catalog }), /stage/);
});

test("100,000 calls work quickly and one more is refused", () => {
  const started = performance.now();
  // Input runs from 0 to 99,999, which adds up to 4,999,950,000 tokens at $2. No output.
  const result = run({ calls: 100000, input: 0, growth: 1, output: 0 });
  assert.ok(performance.now() - started < 2000);
  assert.equal(result.inputTokens, 4999950000);
  assert.ok(Math.abs(result.expected - 9999.9) < 1e-6);
  assert.throws(() => run({ calls: 100001 }), /up to 100,000 calls/);
  assert.throws(() => run({ calls: 1000, repeats: 101 }), /up to 100,000 calls/);
});

// Rows in the shape the planner's usualSession takes. The middle session by cost is the usual one.
let clock = 0;
const call = (session, cost, over) => ({ t: clock += 1000, row: { source: "claude-code", session, model: "plain", agent: "main",
  input: 1000, cached: 0, cacheWrite: 0, output: 100, cost, ...over } });
const others = () => ["low", "high"].flatMap((name, i) => [1, 2, 3].map(() => call(name, i ? 9 : 0.1)));

test("starting stages repeat the usual session", () => {
  const rows = [...others(),
    call("usual", 1, { input: 1000, cached: 0, cacheWrite: 750, cacheWrite1h: 750, output: 100 }),
    call("usual", 1, { agent: "subagent", model: "tiered", input: 400, cached: 100, output: 40 }),
    call("usual", 1, { input: 2000, cached: 1000, cacheWrite: 750, output: 200 }),
    call("usual", 1, { agent: "subagent", model: "tiered", input: 600, cached: 150, output: 60 }),
    call("usual", 1, { input: 3000, cached: 2000, output: 300 })];
  assert.deepEqual(startingStages(rows, prices).stages, [
    { name: "Main agent", model: "plain", calls: 3, repeats: 1, input: 1000, growth: 1000, output: 200, cacheShare: 0.5, cacheWriteShare: 0.25, cacheWrite1hShare: 0.125, retry: null },
    { name: "Subagents", model: "tiered", calls: 2, repeats: 1, input: 500, growth: 0, output: 50, cacheShare: 0.25, cacheWriteShare: 0, cacheWrite1hShare: 0, retry: null },
  ]);
  assert.equal(forecast(startingStages(rows, prices).stages, prices).inputTokens, 7000);
});

test("a forecast of the usual session's own main stage lands close to what that session cost", () => {
  // Each cost is worked out by hand from the prices of "writes", per 1M tokens.
  const usual = (cost, input, cached, cacheWrite, cacheWrite1h, output) =>
    call("usual", cost, { model: "writes", input, cached, cacheWrite, cacheWrite1h, output });
  const rows = [...[1, 2, 3].map(() => call("low", 0.01)), ...[1, 2, 3].map(() => call("high", 9)),
    usual(0.081, 20000, 0, 19000, 19000, 300), // 1,000 x 2 + 19,000 x 4 + 300 x 10
    usual(0.0306, 24000, 19000, 4900, 4900, 700), // 100 x 2 + 19,000 x 0.2 + 4,900 x 4 + 700 x 10
    usual(0.03798, 31000, 23900, 7000, 7000, 500), // 100 x 2 + 23,900 x 0.2 + 7,000 x 4 + 500 x 10
    usual(0.02039, 33000, 30900, 2000, 0, 901)]; // 100 x 2 + 30,900 x 0.2 + 2,000 x 2.5 + 901 x 10
  const recorded = 0.16997;
  const { expected } = forecast(startingStages(rows, prices).stages, prices);
  // They differ because the shares are rounded to a tenth of a percent, and tokens and output to whole numbers per call.
  // A session that mixes models or crosses a price tier can differ by more, since a stage has one model and a straight
  // line of input.
  assert.notEqual(expected, recorded);
  assert.ok(Math.abs(expected - recorded) / recorded < 0.01, `${expected} is not within 1% of ${recorded}`);
});

test("starting shares never add up to more than the whole input", () => {
  // 1,999 and 1 of 2,000 are 99.95% and 0.05%, which both round up.
  const rows = [...others(), ...[1, 2, 3].map(() => call("usual", 1, { input: 2000, cached: 1999, cacheWrite: 1, cacheWrite1h: 1 }))];
  const [main] = startingStages(rows, prices).stages;
  assert.deepEqual([main.cacheShare, main.cacheWriteShare, main.cacheWrite1hShare], [1, 0, 0]);
  assert.equal(forecast([main], { price, catalog }).status, "estimated");
});

test("starting stages keep the session's input when its history shrinks or jumps", () => {
  const inputs = list => startingStages([...others(), ...list.map(input => call("usual", 1, { input, cached: null }))], prices).stages[0];
  // History that shrinks has no growth, so every call gets the average.
  assert.deepEqual([inputs([3000, 2000, 1000]).input, inputs([3000, 2000, 1000]).growth], [2000, 0]);
  // A line through 0, 0, 0, 4,000 would start below 0. It starts at 0 or just above, and still adds up to 4,000.
  const late = inputs([0, 0, 0, 4000]);
  assert.ok(late.input >= 0);
  assert.ok(Math.abs(late.calls * late.input + late.growth * 6 - 4000) <= 2);
  assert.equal(late.cacheShare, 0);
});

test("starting stages skip rows without counts, and need three sessions", () => {
  const rows = [...others(), ...[1, 2, 3].map(() => call("usual", 1)), call("usual", 0, { input: null, output: null })];
  assert.equal(startingStages(rows, prices).stages.length, 1);
  assert.equal(startingStages(rows, prices).stages[0].calls, 3);
  assert.equal(startingStages(rows.slice(0, 6), prices), null);
  assert.equal(startingStages([], prices), null);
});

test("the limit counts every stage, so many stages stay as quick as one", () => {
  assert.equal(run(...Array(20).fill({ calls: 5000 })).calls, 100000);
  const started = performance.now();
  assert.throws(() => run(...Array(20).fill({ calls: 100000, growth: 1 })), /add up to 2,000,000 calls.*up to 100,000 calls/);
  assert.ok(performance.now() - started < 100, "refused before any call is priced");
});

test("times repeats the whole run, and going over the limit names the field that was used", () => {
  const many = (times, ...stages) => forecast(stages.map(stage), { ...prices, times });
  // Two calls of $0.003, 20 times.
  const result = many(20, {}, {});
  near(result.expected, 0.12);
  assert.deepEqual([result.calls, result.inputTokens, result.stages[0].calls], [40, 40000, 20]);
  assert.throws(() => many(501, { calls: 200 }), { message: "\"How many times?\" can be at most 500 here. One run has 200 calls, and a forecast covers up to 100,000 calls." });
  assert.throws(() => many(5, { calls: 60000 }, { calls: 60000 }), /Lower "Calls" or "Repeats in each run"/, "one run alone is over");
  for (const times of [0, 1.5, NaN, null]) assert.throws(() => many(times, {}), /How many times/);
  assert.throws(() => many(1000, { input: Number.MAX_SAFE_INTEGER }), /too many input tokens/);
});

test("a tie names no stage, even when rounding makes one a hair larger", () => {
  assert.equal(run({ name: "A" }, { name: "B" }).dominant, null);
  // 0.1 + 0.2 and 0.3 in dollars: the same cost, reached by a different road.
  assert.equal(run({ name: "A", calls: 3, input: 50000, output: 0 }, { name: "B", input: 150000, output: 0, retry: { chance: 0, cap: 0 } }).dominant, null);
  const nudged = createPricer({ catalog: { models: { a: { input: 0.3, output: 0 }, b: { input: 0.1 + 0.2, output: 0 } } } });
  assert.equal(forecast([stage({ name: "A", model: "a" }), stage({ name: "B", model: "b" })], { price: nudged, catalog }).dominant, null);
  assert.equal(run({ name: "A", output: 101 }, { name: "B" }).dominant, "A", "a real difference still counts");
});

test("what a forecast leaves out is always said", () => {
  assert.ok(run({}).assumptions.includes("Only tokens are counted. Fast mode, regional prices, batch discounts and paid tools are left out."));
});

// The bundled price list, so these sessions are priced as the ledger prices them.
const real = { catalog: loadCatalog(), price: createPricer() };
const priced = over => { const item = call("usual", 0, over); item.row.cost = real.price(item.row).cost; return item; };
// One session of these calls that is the middle one by cost.
const around = items => {
  const cost = items.reduce((total, { row }) => total + (row.cost ?? 0), 0);
  return [...items, ...[1, 2, 3].map(() => call("low", cost / 100)), ...[1, 2, 3].map(() => call("high", cost))];
};
const recordedCost = items => items.reduce((total, { row }) => total + (row.cost ?? 0), 0);

test("a main agent on two models gets a stage for each, whichever made more calls", () => {
  for (const [opus, haiku] of [[20, 21], [21, 20]]) {
    // The two take turns, as one history grows from 20,000 by 1,500 a call.
    const items = Array.from({ length: opus + haiku }, (_, i) => priced({ model: i % 2 === (opus > haiku ? 0 : 1) ? "claude-opus-5-5" : "claude-haiku-5-5",
      input: 20000 + i * 1500, cached: i ? 18000 + i * 1500 : 0, cacheWrite: 1500, cacheWrite1h: 1500, output: 900 }));
    const start = startingStages(around(items), real);
    assert.deepEqual(start.stages.map(({ name, calls }) => [name, calls]), [["Main agent, claude-opus-5-5", opus], ["Main agent, claude-haiku-5-5", haiku]]);
    // Each model sees every second step of the history, so its own calls grow twice as fast.
    assert.ok(start.stages.every(({ growth }) => growth === 3000));
    const { expected } = forecast(start.stages, real);
    assert.ok(Math.abs(expected / recordedCost(items) - 1) < 0.05, `${expected} for ${recordedCost(items)}`);
    assert.equal(start.session, null);
  }
});

test("a stage for calls that name no model stays, so the forecast asks for one", () => {
  const { stages } = startingStages([...others(), ...[1, 2, 3].map(() => call("usual", 1)), call("usual", 0, { agent: "subagent", model: null, cost: null })], prices);
  assert.deepEqual(stages.map(({ name, model, calls }) => [name, model, calls]), [["Main agent", "plain", 3], ["Subagents", "", 1]]);
  assert.throws(() => forecast(stages, prices), /^Error: Subagents: choose a model\.$/);
});

test("more than six models are cut to the six that matter, and what is left out is counted in dollars", () => {
  const models = [["a", 5], ["b", 4], ["c", 3], ["d", 2], ["e", 1], ["f", 0.5], ["g", 0.25]];
  const items = [...models.map(([model, cost]) => call("usual", cost, { model })), call("usual", null, { model: "mystery" })];
  const start = startingStages(around(items), prices);
  // The one with no price is kept, as leaving it out would hide that the cost is not known.
  assert.deepEqual(start.stages.map(({ model }) => model).sort(), ["a", "b", "c", "d", "e", "mystery"]);
  assert.deepEqual(start.left, { calls: 2, cost: 0.75, unpriced: 0 });
  assert.equal(startingStages([...others(), ...[1, 2, 3].map(() => call("usual", 1))], prices).left, null);
});

test("fast mode and regional prices in the usual session are named", () => {
  const opus = over => Array.from({ length: 40 }, () => priced({ model: "claude-opus-5-5", input: 10000, output: 1000, ...over }));
  const of = items => startingStages(around(items), real);
  // 10,000 x $4 + 1,000 x $20 is $0.06 a call, $2.40 for 40, and twice that in fast mode.
  const fast = of(opus({ speed: "fast" }));
  assert.deepEqual(fast.extras, ["fast mode"]);
  near(fast.session.cost, 4.8);
  near(fast.session.forecast, 2.4);
  assert.deepEqual(of(opus({ speed: "fast", geo: "us" })).extras, ["fast mode", "regional prices"]);
  assert.deepEqual(of(opus({ speed: "standard", geo: "global" })).extras, []);
  // A model with no fast price pays nothing more for it, so there is nothing to say.
  assert.deepEqual(startingStages(around([1, 2, 3].map(() => call("usual", 1, { speed: "fast" }))), prices).extras, []);
});

test("a session the straight line gets wrong by more than 5% comes with what it really cost", () => {
  // Two climbs from 20,000 to 362,000 with a compaction between them. The top of each climb is over gpt-5.4's 272,000 tier.
  const items = Array.from({ length: 40 }, (_, i) => priced({ model: "gpt-5.4", input: 20000 + (i % 20) * 18000, cached: i % 20 ? 2000 + (i % 20) * 18000 : 0, output: 500 }));
  const start = startingStages(around(items), real);
  near(start.session.cost, recordedCost(items));
  near(start.session.forecast, forecast(start.stages, real).expected);
  assert.ok(start.session.forecast < start.session.cost * 0.95);
  // A climb that stays in one tier is a straight line, so there is nothing to warn about.
  assert.equal(startingStages(around(items.slice(0, 14)), real).session, null);
  // With a call that has no price the recorded cost is not the whole cost, so it is not compared.
  assert.equal(startingStages(around([...items, call("usual", null, { model: "mystery" })]), real).session, null);
});

test("the cost estimate and the forecast agree on the main agent of the same session", () => {
  const at = item => ({ ...item.row, at: new Date(Date.parse("2026-12-01T00:00:00Z") + item.t).toISOString() });
  const climb = (name, n, agent) => Array.from({ length: n }, (_, i) => { const item = priced({ session: name, agent, model: "claude-sonnet-5",
    input: 24000 + i * 2500, cached: i ? 21400 + i * 2500 : 0, cacheWrite: i ? 2500 : 23900, cacheWrite1h: i ? 2500 : 23900, output: 600 + i }); return item; });
  const calls = [...climb("one", 10, "main"), ...climb("two", 18, "main"), ...climb("two", 6, "subagent"), ...climb("three", 30, "main"),
    // Sessions without a main agent belong to neither card.
    ...["x", "y", "z"].flatMap(name => climb(name, 4, "subagent"))].map(at);
  const usual = usualTool(calls);
  const [main, sub, ...rest] = startingStages(usual.rows, real).stages;
  assert.deepEqual([main.calls, sub.calls, rest.length], [usual.start.calls, usual.start.subagents.calls, 0]);
  const { middle } = estimate(usual.start, real);
  const { expected } = forecast([main], real);
  // Both round: the estimate to whole tokens per call, the forecast to a tenth of a percent of the input.
  assert.ok(Math.abs(expected / middle - 1) < 0.01, `${expected} and ${middle}`);
  assert.ok(Math.abs(forecast([sub], real).expected / usual.start.subagents.cost - 1) < 0.01);
});
