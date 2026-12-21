"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { openLedger } = require("../desktop/ledger.cjs");
const { comparisonForUi } = require("../desktop/model-compare.cjs");
const { whatIf } = require("../desktop/what-if.cjs");

const NOW = Date.parse("2026-01-03T00:00:00Z");
// USD per 1M tokens.
const catalog = { fetchedAt: "2026-01-01", models: {
  target: { provider: "test", mode: "chat", input: 10, output: 20, cacheRead: 1, cacheWrite: 12, cacheWrite1h: 16 },
  tiered: { provider: "test", mode: "chat", input: 1, output: 2, cacheRead: 0.1, tiers: [{ above: 200000, input: 2, output: 4, cacheRead: 0.2 }] },
  uncached: { provider: "test", mode: "chat", input: 10, output: 20 },
} };
const call = values => ({ model: "target", input: 1000000, output: 0, cached: 0, cacheWrite: 0, cacheWrite1h: 0, ...values });

// Frozen rows, so writing to one throws. Each read is counted.
function stub(rows, prices = []) {
  const ledger = { reads: 0, prices: () => prices, comparisonRows: async () => { ledger.reads++; return Object.freeze(rows.map(Object.freeze)); } };
  return ledger;
}
const run = (rows, options, prices) => whatIf(7, stub(rows, prices), catalog, { model: "target", ...options }, NOW);
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test("nothing changed equals the price comparison exactly, from a real ledger", async t => {
  const folder = mkdtempSync(join(tmpdir(), "what-if-"));
  const ledger = openLedger(join(folder, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(folder, { recursive: true, force: true }); });
  const base = { source: "claude-code", at: "2026-01-02T00:00:00.000Z", model: "target" };
  ledger.insert([
    { ...base, extId: "a", input: 123457, cached: 100003, cacheWrite: 7919, cacheWrite1h: 1013, output: 331 },
    { ...base, extId: "b", input: 250007, cached: 77, cacheWrite: 0, output: 1709 },
    { ...base, extId: "c", input: 0, output: 13 },
    { ...base, extId: "d", input: 9001, output: 17 },
  ]);
  for (const model of ["target", "tiered", "uncached"]) {
    const comparison = await comparisonForUi(7, ledger, catalog, NOW, [model]);
    const result = await whatIf(7, ledger, catalog, { model, cacheShare: null, maxInput: null }, NOW);
    assert.equal(result.baseline, comparison.models.find(item => item.model === model).cost);
    assert.ok(result.baseline > 0);
    assert.equal(result.changed, result.baseline);
    assert.equal(result.difference, 0);
    assert.equal(result.percent, 0);
    assert.equal(result.calls, comparison.calls);
  }
});

test("a higher and a lower cache share", async () => {
  // Now: 600k at $10, 400k at $1, 100k out at $20 = 6 + 0.4 + 2 = 8.4.
  const rows = [call({ cached: 400000, output: 100000 })];
  // 200k at $10, 800k at $1 = 2 + 0.8 + 2 = 4.8.
  const higher = await run(rows, { cacheShare: 0.8 });
  near(higher.baseline, 8.4);
  near(higher.changed, 4.8);
  near(higher.difference, -3.6);
  near(higher.percent, -3.6 / 8.4 * 100);
  assert.deepEqual([higher.model, higher.calls, higher.fetchedAt, higher.noCachePrice, higher.reason], ["target", 1, "2026-01-01", false, null]);
  // 900k at $10, 100k at $1 = 9 + 0.1 + 2 = 11.1.
  near((await run(rows, { cacheShare: 0.1 })).changed, 11.1);
  near((await run(rows, { cacheShare: 0 })).changed, 12);
  near((await run(rows, { cacheShare: 1 })).changed, 3);
});

// A session whose input grows, with only what is new written to the cache for 1 hour.
const growing = Array.from({ length: 8 }, (_, i) => call({ input: 20001 + 3001 * i, cached: i ? 16777 + 3001 * (i - 1) : 0,
  cacheWrite: i ? 3001 : 20001, cacheWrite1h: i ? 3001 : 20001, output: 500 }));
const total = (rows, name) => rows.reduce((sum, row) => sum + row[name], 0);

test("the real share gives back the baseline, with and without an input cap", async () => {
  const mixed = [...growing, call({ input: 77777, cached: 1234, cacheWrite: 5555, cacheWrite1h: 1111 }), call({ input: 9 }), call({ input: 0, cached: null })];
  for (const rows of [growing, mixed, [call()], [call({ cached: 1000000 })]]) {
    const real = (await run(rows, {})).cacheShareNow;
    const result = await run(rows, { cacheShare: real });
    assert.equal(result.changed, result.baseline);
    assert.equal(result.cacheLowered, false);
  }
  // A cap that reaches no call leaves the share where it is.
  const real = (await run(growing, {})).cacheShareNow;
  assert.equal((await run(growing, { cacheShare: real, maxInput: 1000000 })).difference, 0);
});

test("the share asked for is the share of all input after the change, and writes shrink with the rest", async () => {
  // A catalog where only cached tokens cost anything, so the changed total counts them. The other counts one kind each.
  const only = async (field, rows, options) => {
    const rates = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, [field]: 1 };
    const result = await whatIf(7, stub(rows), { models: { target: { mode: "chat", ...rates } } }, { model: "target", ...options }, NOW);
    return [result.baseline * 1e6, result.changed * 1e6];
  };
  const rows = [...growing, call({ input: 400000, cached: 100000, cacheWrite: 90000, cacheWrite1h: 30000 })];
  for (const maxInput of [null, 30000]) {
    const input = total(rows.map(row => ({ input: Math.min(row.input, maxInput ?? row.input) })), "input");
    for (const cacheShare of [0, 0.1, 0.333, 0.5, 0.832, 0.95, 1]) {
      const [, cached] = await only("cacheRead", rows, { cacheShare, maxInput });
      assert.ok(Math.abs(cached - cacheShare * input) <= rows.length, `${cached} of ${input} at ${cacheShare}`);
      const kinds = [cached];
      for (const field of ["input", "cacheWrite", "cacheWrite1h"]) kinds.push((await only(field, rows, { cacheShare, maxInput }))[1]);
      assert.ok(Math.abs(kinds.reduce((sum, n) => sum + n, 0) - input) < 1e-3, "every token is still counted once");
    }
  }
  // Halving what is not cached halves the 5 minute and the 1 hour writes.
  const one = [call({ cached: 200000, cacheWrite: 400000, cacheWrite1h: 100000 })];
  for (const [field, before, after] of [["input", 400000, 200000], ["cacheWrite", 300000, 150000], ["cacheWrite1h", 100000, 50000]]) {
    const [was, is] = await only(field, one, { cacheShare: 0.6 });
    near(was, before);
    near(is, after);
  }
  // At 1 nothing but cached input is left. At 0 the writes stay and the cached tokens become plain input.
  assert.deepEqual((await only("cacheWrite", one, { cacheShare: 1 }))[1], 0);
  near((await only("cacheWrite", one, { cacheShare: 0 }))[1], 300000);
  near((await only("input", one, { cacheShare: 0 }))[1], 600000);
});

test("a share under the real one is flagged", async () => {
  assert.equal((await run(growing, { cacheShare: 0.2 })).cacheLowered, true);
  assert.equal((await run(growing, { cacheShare: 0.99 })).cacheLowered, false);
  assert.equal((await run(growing, { maxInput: 20000 })).cacheLowered, false);
});

test("a higher cache share shrinks cache writes and keeps their split", async () => {
  const rows = [call({ cached: 200000, cacheWrite: 400000, cacheWrite1h: 100000 })];
  // 400k plain, 200k read, 300k written at $12, 100k at $16 = 4 + 0.2 + 3.6 + 1.6.
  // At 80% a quarter of the rest is left: 800k read, 100k plain, 75k at $12, 25k at $16 = 0.8 + 1 + 0.9 + 0.4.
  const result = await run(rows, { cacheShare: 0.8 });
  near(result.baseline, 9.4);
  near(result.changed, 3.1);
});

test("an input cap scales the cache counts and can bring a call under a price tier", async () => {
  const rows = [call({ input: 400000, cached: 200000, output: 100000 }), call({ input: 100000 })];
  // Over 200k: 200k at $2, 200k at $0.20, 100k out at $4 = 0.84. The small call is 100k at $1 = 0.1.
  // Capped at 200k: 100k at $1, 100k at $0.10, 100k out at $2 = 0.31. The small call is unchanged.
  const result = await run(rows, { model: "tiered", maxInput: 200000 });
  near(result.baseline, 0.94);
  near(result.changed, 0.41);
  // Writes scale too: 250k plain, 100k read, 100k at $12, 50k at $16.
  near((await run([call({ cached: 200000, cacheWrite: 300000, cacheWrite1h: 100000 })], { maxInput: 500000 })).changed, 2.5 + 0.1 + 1.2 + 0.8);
});

test("both changes together cap the input first", async () => {
  // Capped at 500k, then 80% of that is read: 100k at $10, 400k at $1.
  const result = await run([call({ cached: 100000 })], { cacheShare: 0.8, maxInput: 500000 });
  near(result.baseline, 9.1);
  near(result.changed, 1.4);
});

test("a model with no cache price pays the input price for cached tokens and says so", async () => {
  const rows = [call({ cached: 400000 })];
  const result = await run(rows, { model: "uncached", cacheShare: 0.9 });
  near(result.baseline, 10);
  near(result.changed, 10);
  assert.equal(result.noCachePrice, true);
  // A typed price without a cache price replaces the listed one, and one with a cache price supplies it.
  const typed = await run(rows, { cacheShare: 0.9 }, [{ model: "target", input: 5, output: 5, cached: null }]);
  near(typed.changed, 5);
  assert.deepEqual([typed.noCachePrice, typed.custom, result.custom], [true, true, false]);
  const supplied = await run(rows, { model: "uncached", cacheShare: 0.9 }, [{ model: "uncached", input: 5, output: 5, cached: 1 }]);
  near(supplied.changed, 0.5 + 0.9);
  assert.equal(supplied.noCachePrice, false);
});

test("a model with no price is unavailable, never 0", async () => {
  for (const rows of [[call()], [call({ model: "mystery" })]]) {
    const result = await run(rows, { model: "mystery", cacheShare: 0.5 });
    assert.deepEqual([result.baseline, result.changed, result.difference, result.percent], [null, null, null, null]);
    assert.match(result.reason, /mystery/);
  }
});

test("a price that is not from the list is not said to be", async () => {
  const listed = async (model, prices) => { const result = await run([call()], { model }, prices); return [result.listed, result.custom, result.baseline]; };
  assert.deepEqual(await listed("target"), [true, false, 10]);
  assert.deepEqual(await listed("mine", [{ model: "mine", input: 4, output: 4, cached: null }]), [false, true, 4]);
  // Retired, so the pricer keeps its last published price.
  assert.deepEqual(await listed("claude-sonnet-4"), [false, false, 3]);
});

test("a free model is called free, and only an unknown price is called unknown", async () => {
  const models = { ...catalog.models, free: { provider: "test", mode: "chat", input: 0, output: 0 }, vectors: { provider: "test", mode: "embedding", input: 1, output: 0 } };
  const typed = model => [{ model, input: 0, output: 0, cached: 0 }];
  for (const [model, prices] of [["free", []], ["uncached", typed("uncached")], ["mystery", typed("mystery")], ["mystery:free", []]]) {
    for (const rows of [[call()], [call({ model })]]) {
      const result = await whatIf(7, stub(rows, prices), { ...catalog, models }, { model, cacheShare: 0.5 }, NOW);
      assert.deepEqual([result.baseline, result.changed, result.difference, result.percent], [0, 0, 0, null]);
      assert.equal(result.reason, `${model} is free, so these calls would cost nothing with or without a change.`);
      assert.equal(result.custom, prices.length > 0);
    }
  }
  // An embedding model has a price, and the comparison leaves it out.
  const vectors = await whatIf(7, stub([call({ model: "vectors" })]), { ...catalog, models }, { model: "vectors" }, NOW);
  assert.deepEqual([vectors.baseline, vectors.reason], [null, "vectors does not write answers, so its price cannot be compared."]);
  const mystery = await run([call()], { model: "mystery" });
  assert.equal(mystery.reason, "There is no known price for mystery. You can add one in Sources and settings.");
});

test("calls without full cache counts and with zero input count the same in both runs", async () => {
  const left = [
    call({ cached: null }), call({ cacheWrite: null }), call({ cacheWrite: 1000, cacheWrite1h: null }),
    call({ cached: 900000, cacheWrite: 200000 }), call({ cacheWrite: 10, cacheWrite1h: 20 }), call({ cached: -1 }), call({ cached: 1.5 }),
    call({ cacheWrite1h: -1 }), call({ input: 0, cached: 1 }), call({ input: null }), call({ output: null }), call({ granularity: "session" }),
  ];
  const counted = [
    call({ cacheWrite1h: null }), call({ input: 0, output: 100000 }),
    call({ input: 0, output: 100000, cached: null, cacheWrite: null, cacheWrite1h: null }),
  ];
  const seen = [];
  for (const options of [{}, { cacheShare: 0.5 }, { maxInput: 1000 }, { cacheShare: 1, maxInput: 1 }]) {
    const result = await run([...left, ...counted], options);
    assert.deepEqual([result.calls, result.snapshots, result.incomplete], [3, 1, 11]);
    near(result.baseline, 10 + 2 + 2);
    seen.push(result.changed);
    // The excluded rows add nothing after the change either.
    assert.equal(result.changed, (await run(counted, options)).changed);
  }
  near(seen[1], 5.5 + 4);
});

test("no calls in the range gives a reason and no figure", async () => {
  for (const rows of [[], [call({ cached: null })]]) {
    const result = await run(rows, { cacheShare: 0.5 });
    assert.deepEqual(result, { days: 7, model: "target", calls: 0, snapshots: 0, incomplete: rows.length, cacheShareNow: null, baseline: null, changed: null,
      difference: null, percent: null, fetchedAt: "2026-01-01", listed: true, custom: false, noCachePrice: false, cacheLowered: false, reason: "No calls with full token counts in this range." });
  }
});

test("with no model given the one with the most counted calls is used, with the real cache share", async () => {
  const rows = [
    call({ model: "uncached" }), call({ cached: 500000 }), call({ input: 500000, cached: 100000 }),
    // Neither of these counts, so they do not make this model the most used.
    ...Array.from({ length: 5 }, () => call({ model: "tiered", cached: null })), call({ model: "tiered", granularity: "session", cached: 1000000 }),
  ];
  const result = await run(rows, { model: null });
  assert.equal(result.model, "target");
  // 600k of 2.5M input tokens.
  assert.equal(result.cacheShareNow, 0.24);
  assert.equal(result.baseline, (await run(rows, {})).baseline);
  assert.equal(result.changed, result.baseline);
  // The share is the real one, whatever is tried.
  assert.equal((await run(rows, { cacheShare: 0.9 })).cacheShareNow, 0.24);
  const none = await run([], { model: null });
  assert.deepEqual([none.model, none.reason], [null, "No calls with full token counts in this range."]);
  const unnamed = await run([call({ model: null })], { model: null });
  assert.deepEqual([unnamed.model, unnamed.baseline, unnamed.reason], [null, null, "These calls do not name a model. Choose one."]);
});

test("calls that cost nothing have no percent", async () => {
  const result = await run([call({ input: 0 })], { cacheShare: 0.5 });
  assert.deepEqual([result.baseline, result.changed, result.percent], [0, 0, null]);
});

test("a ledger that changes during the read is read once more, with its prices, before the person is told", async () => {
  const typed = [];
  const ledger = stub([call({ output: 100000 })], typed);
  const read = ledger.comparisonRows;
  let changes = 1;
  ledger.comparisonRows = async () => {
    const rows = await read();
    if (changes-- <= 0) return rows;
    // The change can be a price the owner just typed.
    typed.splice(0, 1, { model: "target", input: 100, cached: 1, output: 20 });
    throw new Error("The ledger changed during the price comparison. Please try again.");
  };
  const options = { model: "target", cacheShare: null, maxInput: null };
  near((await whatIf(7, ledger, catalog, options, NOW)).baseline, 102);
  assert.equal(ledger.reads, 2);
  changes = 2;
  await assert.rejects(whatIf(7, ledger, catalog, options, NOW), /The ledger changed/);
  assert.equal(ledger.reads, 4);
  // Any other failure is told at once.
  ledger.comparisonRows = async () => { ledger.reads++; throw new Error("disk I/O error"); };
  await assert.rejects(whatIf(7, ledger, catalog, options, NOW), /disk I\/O error/);
  assert.equal(ledger.reads, 5);
});

test("bad input is refused before the ledger is read", async () => {
  const ledger = stub([call()]);
  const refuse = (options, message, days = 7) => assert.rejects(whatIf(days, ledger, catalog, options, NOW), message);
  for (const model of ["", 5]) await refuse({ model }, /Choose a model/);
  for (const cacheShare of [-0.1, 1.1, NaN, "0.5"]) await refuse({ model: "target", cacheShare }, /from 0% to 100%/);
  for (const maxInput of [0, -1, 1.5, Infinity, "10"]) await refuse({ model: "target", maxInput }, /most input per call/);
  await refuse({ model: "target" }, /Invalid comparison range/, 8);
  assert.equal(ledger.reads, 0);
});

test("the rows are read once, never changed, and a long list yields", async () => {
  const rows = Array.from({ length: 20000 }, () => call({ cached: 400000 }));
  const before = structuredClone(rows);
  const ledger = stub(rows);
  let turns = 0;
  let done = false;
  const tick = () => { if (!done) { turns++; setImmediate(tick); } };
  setImmediate(tick);
  await whatIf(7, ledger, catalog, { model: "target", cacheShare: 0.8, maxInput: 500000 }, NOW);
  done = true;
  assert.equal(ledger.reads, 1);
  assert.deepEqual(rows, before);
  // Three passes over 20,000 rows, each giving way every 4096.
  assert.ok(turns >= 12, `${turns} turns`);
});
