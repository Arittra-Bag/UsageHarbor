"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPricer } = require("../desktop/pricing.cjs");
const { usualSession } = require("../desktop/planner.cjs");
const { callCost, checkCounts, estimate, starting, typedPrice, usualTool } = require("../desktop/estimate.cjs");

const catalog = { fetchedAt: "2026-12-02", models: {
  plain: { provider: "openai", mode: "chat", input: 3, output: 15 },
  readonly: { provider: "openai", mode: "chat", input: 3, output: 15, cacheRead: 0.3 },
  short: { provider: "anthropic", mode: "chat", input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  opus: { provider: "anthropic", mode: "chat", input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 },
  haiku: { provider: "anthropic", mode: "chat", input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25, cacheWrite1h: 2 },
  cache: { provider: "anthropic", mode: "chat", input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 },
  tiered: { provider: "anthropic", mode: "chat", input: 3, output: 15, tiers: [{ above: 200000, input: 6, output: 22.5 }] },
} };
const prices = (overrides = []) => ({ price: createPricer({ catalog, overrides }), catalog });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);
const flat = count => ({ low: count, middle: count, high: count });

test("4,000 input and 1,000 output tokens at $3 and $15 per million cost $0.027", () => {
  assert.equal(callCost({ model: "plain", input: 4000, output: 1000 }, prices().price), 0.027);
  const found = estimate({ model: "plain", calls: 10, input: 4000, output: { low: 0, middle: 1000, high: 2000 } }, prices());
  // Input alone is $0.012 a call, and each 1,000 output tokens add $0.015.
  near(found.low, 0.12);
  near(found.middle, 0.27);
  near(found.high, 0.42);
  const { low, middle, high, assumptions, ...rest } = found;
  assert.deepEqual(rest, { status: "estimated", model: "plain", calls: 10, inputTokens: 40000, source: "LiteLLM", fetchedAt: "2026-12-02", custom: false, listed: true, reason: null });
  assert.match(assumptions.join("\n"), /4,000 input tokens.*\n.*0, 1,000 and 2,000 output tokens per call/);
});

test("each call is priced on its own side of a price tier, never the total", () => {
  const { price } = prices();
  near(callCost({ model: "tiered", input: 200000, output: 1000 }, price), 0.615);
  near(callCost({ model: "tiered", input: 200001, output: 1000 }, price), 1.222506);
  // Ten calls hold 2 million tokens together, and each still pays the lower price.
  const under = estimate({ model: "tiered", calls: 10, input: 200000, output: flat(1000) }, prices());
  near(under.middle, 6.15);
  assert.doesNotMatch(under.assumptions.join(), /long prompt/);
  const over = estimate({ model: "tiered", calls: 10, input: 200001, output: flat(1000) }, prices());
  near(over.middle, 12.22506);
  assert.match(over.assumptions.join(), /long prompt price/);
});

test("cache reads, 5 minute writes and 1 hour writes each pay their own price", () => {
  // 10,000 plain at $3, 80,000 read at $0.30, 4,000 written at $3.75, 6,000 written for 1 hour at $6 and 1,000 output at $15.
  // $0.03 + $0.024 + $0.015 + $0.036 + $0.015 = $0.12.
  const call = { model: "cache", input: 100000, cached: 80000, cacheWrite: 10000, cacheWrite1h: 6000 };
  near(callCost({ ...call, output: 1000 }, prices().price), 0.12);
  const found = estimate({ ...call, calls: 5, output: flat(1000) }, prices());
  near(found.middle, 0.6);
  assert.match(found.assumptions[0], /80,000 read from the cache and 10,000 written to it, 6,000 of those for 1 hour\./);
  // Without the 1 hour share those 6,000 tokens would cost $3.75 per million, $0.0135 a call less.
  near(callCost({ ...call, cacheWrite1h: 0, output: 1000 }, prices().price), 0.1065);
  // A model with no cache prices charges the input price for them, and the result says so.
  const plain = estimate({ ...call, model: "plain", calls: 1, output: flat(0) }, prices());
  near(plain.middle, 0.3);
  assert.match(plain.assumptions.join(), /No lower price for cached tokens.*No cache write price is known, so tokens written to the cache pay the normal input price/);
});

test("the note on cache writes names the price they really pay", () => {
  const note = (model, cacheWrite1h, typed) => {
    const found = estimate({ model, calls: 1, input: 100000, cacheWrite: 100000, cacheWrite1h, output: flat(0) }, prices(typed));
    return [Number(found.middle.toFixed(6)), found.assumptions.slice(2, -1)];
  };
  const normal = ["No cache write price is known, so tokens written to the cache pay the normal input price."];
  assert.deepEqual(note("readonly", 100000), [0.3, normal]);
  assert.deepEqual(note("readonly", 0), [0.3, normal]);
  assert.deepEqual(note("short", 100000), [0.375, ["No price for 1 hour cache writes is known, so they pay the standard write price."]]);
  assert.deepEqual(note("short", 0), [0.375, []]);
  assert.deepEqual(note("cache", 100000), [0.6, []]);
  // A typed price keeps the list's write prices. With none in the list, writes pay the typed input price.
  assert.deepEqual(note("cache", 100000, [{ model: "cache", input: 1, output: 1 }]), [0.6, []]);
  assert.deepEqual(note("mine", 0, [{ model: "mine", input: 1, output: 1 }]), [0.1, normal]);
});

test("a model with no known price is unavailable, never 0", () => {
  assert.equal(callCost({ model: "mystery", input: 1, output: 1 }, prices().price), null);
  const found = estimate({ model: "mystery", calls: 2, input: 10, output: flat(1) }, prices());
  assert.deepEqual([found.status, found.low, found.middle, found.high, found.reason], ["unavailable", null, null, null, "No price for this model."]);
});

test("a price the owner typed applies and is named", () => {
  const typed = prices([{ model: "plain", input: 1, cached: null, output: 2 }]);
  assert.equal(typedPrice("plain", typed), true);
  assert.equal(typedPrice("cache", typed), false);
  // The price applies to every spelling of the model's id, so every spelling is named as typed.
  for (const model of ["Plain", "openai/plain", "plain-20260102"]) {
    const { middle, custom } = estimate({ model, calls: 1, input: 1000000, output: flat(0) }, typed);
    assert.deepEqual([middle, custom], [1, true], model);
  }
  const found = estimate({ model: "plain", calls: 1, input: 1000000, output: flat(1000000) }, typed);
  assert.deepEqual([found.middle, found.custom], [3, true]);
  // A typed price drops the list's tiers, so no long prompt price is claimed.
  const tiered = estimate({ model: "tiered", calls: 1, input: 300000, output: flat(0) }, prices([{ model: "tiered", input: 1, output: 2 }]));
  near(tiered.middle, 0.3);
  assert.doesNotMatch(tiered.assumptions.join(), /long prompt/);
});

test("a price from outside the list says so", () => {
  const of = model => estimate({ model, calls: 1, input: 1000000, output: flat(0) }, prices());
  assert.equal(of("claude-opus-4-1").middle, 15);
  assert.match(of("claude-opus-4-1").assumptions.join(), /left the price list/);
  assert.equal(of("vendor/thing:free").middle, 0);
  assert.match(of("vendor/thing:free").assumptions.join(), /names this model as free/);
});

test("bad counts are refused in words fit for the window", () => {
  const good = { model: "cache", calls: 1, input: 100, cached: 50, cacheWrite: 50, cacheWrite1h: 50, output: { low: 1, middle: 1, high: 1 } };
  assert.equal(estimate(good, prices()).status, "estimated");
  for (const [change, message] of [[{ calls: 0 }, /number of calls/], [{ calls: 1.5 }, /number of calls/], [{ calls: NaN }, /number of calls/],
    [{ input: undefined }, /input tokens as a whole number/], [{ input: -1 }, /input tokens/], [{ cached: 51 }, /cannot add up to more/],
    [{ cacheWrite1h: 51 }, /1 hour cannot be more/], [{ cached: "50" }, /read from the cache as/], [{ output: { low: 2, middle: 1, high: 3 } }, /low to middle to high/],
    [{ output: { low: 1, middle: 3, high: 2 } }, /low to middle to high/], [{ output: { low: 1, middle: NaN, high: 2 } }, /middle output tokens as/], [{ output: { middle: 1, high: 1 } }, /low output tokens as a whole number/],
    [{ output: { low: 1, high: 1 } }, /middle output tokens as/], [{ output: { low: 1, middle: 1 } }, /high output tokens as/], [{ output: undefined }, /low output tokens as/],
    [{ calls: undefined }, /number of calls as/], [{ model: "" }, /Choose a model/],
    [{ calls: Number.MAX_SAFE_INTEGER }, /too large/]]) assert.throws(() => estimate({ ...good, ...change }, prices()), message);
  assert.throws(() => callCost({ model: "mystery", input: -1 }, prices().price), /input tokens/);
  assert.doesNotThrow(() => checkCounts({ input: 0 }));
});

// One session of count calls with the same counts, a minute apart. It returns ledger rows.
const START = Date.parse("2026-12-01T10:00:00.000Z");
const session = (id, count, over) => Array.from({ length: count }, (_, i) => ({ source: "claude-code", model: "cache", session: id, granularity: null, input: 1000,
  cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: 100, cost: 1, at: new Date(START + i * 60000).toISOString(), ...over }));
const timed = calls => calls.map(row => ({ t: Date.parse(row.at), row }));

test("starting takes the usual session's averages and the spread of output across sessions", () => {
  const calls = [...session("a", 3, { output: 10, cost: 1 }), ...session("b", 4, { output: 200, cost: 2, input: 5000, cached: 3000, cacheWrite: 1000, cacheWrite1h: 600 }),
    ...session("c", 5, { output: 700, cost: 3 }), ...session("short", 2, { output: 9000 })];
  assert.deepEqual(starting(timed(calls)), { model: "cache", calls: 4, input: 5000, cached: 3000, cacheWrite: 1000, cacheWrite1h: 600, output: { low: 10, middle: 200, high: 700 },
    models: ["cache"], recorded: { cost: 8, other: 0, unnamed: 0, unpriced: 0 }, subagents: null });
  // The usual session can itself be the shortest or longest on output, and the range then ends at it.
  const long = calls.map(row => row.session === "b" ? { ...row, output: 800 } : row);
  assert.deepEqual(starting(timed(long)).output, { low: 10, middle: 800, high: 800 });
  const brief = calls.map(row => row.session === "b" ? { ...row, output: 1 } : row);
  assert.deepEqual(starting(timed(brief)).output, { low: 1, middle: 1, high: 700 });
  assert.equal(starting(timed(calls.filter(row => row.session !== "c"))), null);
  assert.equal(starting([]), null);
});

test("starting leaves out session totals and calls without counts, and names the session's main model", () => {
  const base = [...session("a", 3), ...session("b", 3)];
  assert.equal(starting(timed([...base, ...session("c", 3, { granularity: "session" })])), null);
  assert.equal(starting(timed([...base, ...session("c", 3, { input: null })])), null);
  const mixed = session("b", 3).map((row, i) => ({ ...row, cost: 2, model: i ? "cache" : "plain" }));
  assert.equal(starting(timed([...session("a", 3), ...mixed, ...session("c", 3, { cost: 9 })])).model, "cache");
});

test("the averages still fit together after each is rounded", () => {
  // Input averages 10.33, reads 5.67 and writes 4.67, which round to 10, 6 and 5.
  const rows = id => session(id, 3).map((row, i) => ({ ...row, ...[{ input: 11, cached: 6, cacheWrite: 5 }, { input: 10, cached: 5, cacheWrite: 5 }, { input: 10, cached: 6, cacheWrite: 4 }][i] }));
  const start = starting(timed([...rows("a"), ...rows("b"), ...rows("c")]));
  assert.deepEqual([start.input, start.cached, start.cacheWrite], [10, 6, 4]);
  assert.equal(estimate(start, prices()).status, "estimated");
});

test("an estimate from the usual session comes to what that session was recorded to cost", () => {
  const { price } = prices();
  const calls = ["a", "b", "c"].flatMap((id, s) => Array.from({ length: 7 }, (_, i) => {
    const input = 20000 * (s + 1) + 3111 * i;
    const row = { ...session(id, 1)[0], at: new Date(START + i * 60000).toISOString(), input, cached: Math.floor(input * 0.8), cacheWrite: 1500 + 37 * i, cacheWrite1h: 1200 + 31 * i, output: 400 + 53 * i };
    return { ...row, cost: price(row).cost };
  }));
  const recorded = usualSession(timed(calls)).rows.reduce((total, row) => total + row.cost, 0);
  const start = starting(timed(calls));
  const found = estimate(start, prices());
  // Each average is off by at most half a token per call, and no token here costs more than $15 per million.
  assert.ok(Math.abs(found.middle - recorded) <= start.calls * 5 * 0.5 * 15 / 1e6, `${found.middle} against ${recorded}`);
  assert.ok(recorded > 0.1);
});

test("cheap subagents never outvote the main agent, and what they added is stated", () => {
  // Main: 5,000 plain, 90,000 read and 5,000 written for 1 hour, $0.1575 a call. Subagent: 2,000 plain, 15,000 read and
  // 3,000 written, $0.00875 a call. Ten and fifteen of them come to $1.575 and $0.13125, $1.70625 in all.
  const { price } = prices();
  const priced = rows => rows.map(row => ({ ...row, cost: price(row).cost }));
  const calls = ["a", "b", "c"].flatMap(id => priced([
    ...session(id, 10, { agent: "main", model: "opus", input: 100000, cached: 90000, cacheWrite: 5000, cacheWrite1h: 5000, output: 1500 }),
    ...session(id, 15, { agent: "subagent", model: "haiku", input: 20000, cached: 15000, cacheWrite: 3000, output: 300 })]));
  const recorded = usualSession(timed(calls)).rows.reduce((total, row) => total + row.cost, 0);
  near(recorded, 1.70625);
  const { subagents, ...start } = starting(timed(calls));
  assert.deepEqual(start, { model: "opus", calls: 10, input: 100000, cached: 90000, cacheWrite: 5000, cacheWrite1h: 5000, output: flat(1500), models: ["opus"],
    recorded: { cost: start.recorded.cost, other: 0, unnamed: 0, unpriced: 0 } });
  near(start.recorded.cost, 1.575);
  assert.deepEqual([subagents.calls, subagents.unpriced], [15, 0]);
  near(subagents.cost, 0.13125);
  near(estimate(start, prices()).middle + subagents.cost, recorded);
});

test("a main agent on several models starts from the one that cost the most and names them all", () => {
  const rows = id => [...session(id, 4, { agent: "main", model: "haiku", cost: 0.1 }), ...session(id, 2, { agent: "main", model: "opus", cost: 5 }),
    ...session(id, 1, { agent: "subagent", model: "mystery", cost: null })];
  const start = starting(timed([...rows("a"), ...rows("b"), ...rows("c")]));
  assert.deepEqual([start.model, start.models, start.calls], ["opus", ["opus", "haiku"], 6]);
  assert.deepEqual(start.recorded, { cost: 10.4, other: 4, unnamed: 0, unpriced: 0 });
  // A subagent call with no price is counted as such, never as $0.
  assert.deepEqual(start.subagents, { calls: 1, cost: null, unpriced: 1 });
});

test("a main agent whose calls do not all fit one priced model says how many and what they were recorded to cost", () => {
  const { price } = prices();
  // One opus call is $0.1575 and one haiku call $0.00875, as above.
  const big = { agent: "main", input: 100000, cached: 90000, cacheWrite: 5000, cacheWrite1h: 5000, output: 1500 };
  const small = { agent: "main", model: "haiku", input: 20000, cached: 15000, cacheWrite: 3000, output: 300 };
  const start = (...groups) => starting(timed(["a", "b", "c"].flatMap(id => groups.flatMap(([count, over]) => session(id, count, over))).map(row => ({ ...row, cost: price(row).cost }))));
  const mixed = start([10, { ...big, model: "opus" }], [40, small]);
  assert.deepEqual([mixed.model, mixed.calls, mixed.recorded.other, mixed.recorded.unnamed, mixed.recorded.unpriced], ["opus", 50, 40, 0, 0]);
  near(mixed.recorded.cost, 1.925);
  near(estimate(mixed, prices()).middle, 3.325);
  // With a call that has no price, cost cannot rank the models, so the one with the most calls leads.
  const unpriced = start([50, { ...big, model: "mystery" }], [1, small]);
  assert.deepEqual([unpriced.model, unpriced.models, unpriced.recorded.other, unpriced.recorded.unpriced], ["mystery", ["mystery", "haiku"], 1, 50]);
  near(unpriced.recorded.cost, 0.00875);
  assert.equal(estimate(unpriced, prices()).status, "unavailable");
  const unnamed = start([5, { ...big, model: null }], [2, { ...big, model: "opus" }]);
  assert.deepEqual([unnamed.model, unnamed.calls, unnamed.recorded.other, unnamed.recorded.unnamed, unnamed.recorded.unpriced], ["opus", 7, 0, 5, 5]);
  near(unnamed.recorded.cost, 0.315);
  assert.equal(start([4, { ...big, model: "mystery" }]).recorded.cost, null);
});

test("a typed price on a model that left the list says where its cache write price is from", () => {
  const of = (model, cacheWrite) => estimate({ model, calls: 1, input: 1000000, cacheWrite, output: flat(0) }, prices([{ model, input: 1, output: 1 }]));
  const found = of("claude-opus-4-1", 1000000);
  assert.deepEqual([found.middle, found.custom, found.listed], [18.75, true, false]);
  assert.match(found.assumptions.join(), /This model has left the price list, so cache writes use its last published price\./);
  assert.doesNotMatch(of("claude-opus-4-1", 0).assumptions.join(), /published/);
  assert.doesNotMatch(of("cache", 1000).assumptions.join(), /published/);
  assert.doesNotMatch(of("mine", 1000).assumptions.join(), /published/);
});

test("a session with no main agent call is never the start, and few main calls leave the range at the middle", () => {
  const only = ["a", "b", "c"].flatMap(id => session(id, 4, { agent: "subagent" }));
  assert.equal(starting(timed(only)), null);
  const thin = ["a", "b", "c"].flatMap(id => [...session(id, 1, { agent: "main", output: 50 }), ...session(id, 3, { agent: "subagent" })]);
  assert.deepEqual(starting(timed(thin)).output, flat(50));
});

test("usualTool picks the most used tool that has enough sessions", () => {
  const busy = session(null, 40, { source: "relay" });
  const codex = ["x", "y", "z"].flatMap(id => session(id, 3, { source: "codex" }));
  const claude = ["a", "b", "c"].flatMap(id => session(id, 4));
  const found = usualTool([...codex, ...busy, ...claude]);
  assert.deepEqual([found.tool, found.rows.length, found.start.calls], ["claude-code", 12, 4]);
  assert.equal(usualTool(busy), null);
  // Session totals and calls without counts are no reason to pick a tool, as no session is made of them.
  const cline = [...["x", "y", "z"].flatMap(id => session(id, 3, { source: "cline" })), ...session("t", 150, { source: "cline", granularity: "session" }),
    ...session("n", 50, { source: "cline", output: null })];
  assert.equal(usualTool([...cline, ...claude]).tool, "claude-code");
});

test("usualTool counts the accounts its calls came from", () => {
  const of = (...accounts) => usualTool(accounts.flatMap((over, i) => ["a", "b", "c"].flatMap(id => session(`${id}${i}`, 3, over)))).accounts;
  assert.equal(of({}), 1);
  assert.equal(of({}, { account: "work" }), 2);
  assert.equal(of({ seat: "s1" }, { seat: "s2" }), 2, "one folder that switched accounts");
  assert.equal(of({ seat: "s1" }, { account: "work", seat: "s1" }), 1, "two folders signed in to one account");
  assert.equal(of({}, { seat: "s1" }), 1, "older calls that name no account belong to their folder's one");
  assert.equal(of({}, { source: "codex", account: "work" }), 1, "another tool's accounts do not count");
  assert.equal(of({}, { account: "work", granularity: "session" }), 1, "nor do rows no session is made of");
});

test("the gap to the recorded cost is put down to what a forecast follows, or to what it does not", () => {
  const models = { tiered: { input: 1, output: 0, tiers: [{ above: 50000, input: 2 }] }, quick: { input: 1, output: 0, fast: 2 }, dear: { input: 10, output: 0 } };
  const price = createPricer({ catalog: { fetchedAt: "2026-12-02", models }, overrides: [] });
  const gap = calls => {
    const rows = ["a", "b", "c"].flatMap(id => session(id, calls.length, { agent: "main", output: 0 }).map((row, i) => ({ ...row, ...calls[i] })));
    return starting(timed(rows.map(row => ({ ...row, cost: price(row).cost }))), price).gap;
  };
  const inputs = [10000, 30000, 60000, 90000];
  assert.deepEqual(gap(inputs.map(input => ({ model: "tiered", input }))), { extras: [], followed: true }, "a history that grows across a tier");
  assert.deepEqual(gap([...inputs].reverse().map(input => ({ model: "tiered", input }))), { extras: [], followed: false }, "one that shrinks is not followed");
  assert.deepEqual(gap([{ model: "dear", input: 40000 }, { model: "quick", input: 9000 }, { model: "quick", input: 8000 }]), { extras: [], followed: true }, "several models");
  assert.deepEqual(gap(inputs.map(input => ({ model: "quick", input, speed: "fast" }))), { extras: ["fast mode"], followed: false });
  assert.deepEqual(gap(inputs.map(input => ({ model: "dear", input, speed: "fast" }))).extras, [], "a model with no fast price pays nothing for it");
});
