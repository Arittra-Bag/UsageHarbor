"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPricer } = require("../desktop/pricing.cjs");
const { forecast, startingStages } = require("../desktop/workload.cjs");

// USD per 1M tokens. Round made-up prices, so every expected figure below can be checked by hand.
const catalog = { fetchedAt: "2026-12-02", models: {
  plain: { input: 2, output: 10, cacheRead: 0.5 },
  tiered: { input: 1, output: 10, cacheRead: 0.1, tiers: [{ above: 1000, input: 3, output: 20, cacheRead: 0.3 }] },
  writes: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, cacheWrite1h: 4 },
  "tiny-free": { input: 0, output: 0 },
} };
const price = createPricer({ catalog });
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
  assert.throws(() => run({ calls: 100001 }), /at most 100,000 calls/);
  assert.throws(() => run({ calls: 1000, repeats: 101 }), /at most 100,000 calls/);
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
  assert.deepEqual(startingStages(rows), [
    { name: "Main agent", model: "plain", calls: 3, repeats: 1, input: 1000, growth: 1000, output: 200, cacheShare: 0.5, cacheWriteShare: 0.25, cacheWrite1hShare: 0.125, retry: null },
    { name: "Subagents", model: "tiered", calls: 2, repeats: 1, input: 500, growth: 0, output: 50, cacheShare: 0.25, cacheWriteShare: 0, cacheWrite1hShare: 0, retry: null },
  ]);
  assert.equal(forecast(startingStages(rows), { price, catalog }).inputTokens, 7000);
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
  const { expected } = forecast(startingStages(rows), { price, catalog });
  // They differ because the shares are rounded to a tenth of a percent, and tokens and output to whole numbers per call.
  // A session that mixes models or crosses a price tier can differ by more, since a stage has one model and a straight
  // line of input.
  assert.notEqual(expected, recorded);
  assert.ok(Math.abs(expected - recorded) / recorded < 0.01, `${expected} is not within 1% of ${recorded}`);
});

test("starting shares never add up to more than the whole input", () => {
  // 1,999 and 1 of 2,000 are 99.95% and 0.05%, which both round up.
  const rows = [...others(), ...[1, 2, 3].map(() => call("usual", 1, { input: 2000, cached: 1999, cacheWrite: 1, cacheWrite1h: 1 }))];
  const [main] = startingStages(rows);
  assert.deepEqual([main.cacheShare, main.cacheWriteShare, main.cacheWrite1hShare], [1, 0, 0]);
  assert.equal(forecast([main], { price, catalog }).status, "estimated");
});

test("starting stages keep the session's input when its history shrinks or jumps", () => {
  const inputs = list => startingStages([...others(), ...list.map(input => call("usual", 1, { input, cached: null }))])[0];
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
  assert.equal(startingStages(rows).length, 1);
  assert.equal(startingStages(rows)[0].calls, 3);
  assert.equal(startingStages(rows.slice(0, 6)), null);
  assert.equal(startingStages([]), null);
});
