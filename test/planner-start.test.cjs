"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { openLedger } = require("../desktop/ledger.cjs");
const { usualTool } = require("../desktop/estimate.cjs");
const { startingStages } = require("../desktop/workload.cjs");
const { createPricer } = require("../desktop/pricing.cjs");
const { plannerStart } = require("../desktop/planner-start.cjs");

const DAY = 86400000;
const NOW = new Date(2026, 11, 20, 12).getTime();
const catalogOf = input => ({ fetchedAt: "2026-12-01", models: { plain: { input, output: 10 } } });

// Sessions of 4 calls, an hour apart, that end shortly before a time.
const sessions = (names, end, values) => names.flatMap((session, s) => Array.from({ length: 4 }, (_, i) => ({ source: "codex", model: "plain", session,
  extId: `${session}-${i}`, at: new Date(end - (s + 1) * 3600000 + i * 1000).toISOString(), input: 1000 * (s + 1), cached: 0, cacheWrite: 0, output: 100, ...values })));

// A real ledger with its reads counted, and the start answers over it with a clock and a price list the test can move.
function open(t, calls) {
  const folder = mkdtempSync(join(tmpdir(), "planner-start-"));
  const ledger = openLedger(join(folder, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(folder, { recursive: true, force: true }); });
  const world = { ledger, reads: 0, now: NOW, catalog: catalogOf(2) };
  const read = ledger.plannerCalls;
  ledger.plannerCalls = since => { world.reads++; return read(since); };
  ledger.setPricer(row => createPricer({ catalog: world.catalog, overrides: ledger.prices() })(row));
  ledger.insert(calls);
  const prices = () => ({ price: createPricer({ catalog: world.catalog, overrides: ledger.prices() }), catalog: world.catalog });
  const start = plannerStart({ days: 30, ledger, prices, now: () => world.now });
  // What each card got before anything was kept.
  world.fresh = () => {
    const usual = usualTool(ledger.plannerRows(new Date(world.now - 30 * DAY).toISOString(), true).calls);
    return { estimate: { days: 30, tool: usual?.tool ?? null, start: usual?.start ?? null },
      workload: { days: 30, tool: usual?.tool ?? null, start: usual && startingStages(usual.rows, prices()) } };
  };
  world.check = async reads => {
    const [estimate, workload] = await Promise.all([start().estimate, start().workload]);
    assert.deepEqual({ estimate, workload }, world.fresh());
    assert.equal(world.reads, reads);
    return { estimate, workload };
  };
  return world;
}

test("both cards share one read, and opening the page again reads nothing", async t => {
  const world = open(t, sessions(["a", "b", "c"], NOW));
  const { estimate, workload } = await world.check(1);
  assert.deepEqual([estimate.tool, estimate.start.input, workload.start.stages[0].input], ["codex", 2000, 2000]);
  world.now += 60000;
  await world.check(1);
});

test("new usage, a new day and a changed price are never answered from the kept result", async t => {
  // Three sessions leave the 30 days at different times on the next day.
  const world = open(t, [...sessions(["a", "b", "c"], NOW), ...sessions(["old1", "old2"], NOW - 29 * DAY - 10 * 3600000, { input: 9000 })]);
  assert.equal((await world.check(1)).estimate.start.input, 3000);
  world.ledger.insert(sessions(["d", "e", "f", "g"], NOW - DAY, { input: 7000 }));
  assert.equal((await world.check(2)).estimate.start.input, 7000);
  world.now += DAY;
  await world.check(3);
  // A price the owner typed, then a newer price list.
  world.ledger.savePrice("plain", 100, null, 10);
  assert.equal((await world.check(4)).workload.start.stages.length, 1);
  world.catalog = catalogOf(5);
  await world.check(5);
  await world.check(5);
});

test("no usual session is kept too, and a failed read is not", async t => {
  const world = open(t, []);
  assert.deepEqual((await world.check(1)).workload, { days: 30, tool: null, start: null });
  await world.check(1);
  const read = world.ledger.plannerCalls;
  world.ledger.insert(sessions(["a", "b", "c"], NOW));
  world.ledger.plannerCalls = async () => { throw new Error("disk I/O error"); };
  await assert.rejects(world.check(1), /disk I\/O error/);
  world.ledger.plannerCalls = read;
  await world.check(2);
});

test("a long ledger is read in parts with the same rows, also when it changes while it is read", async t => {
  const calls = Array.from({ length: 20000 }, (_, i) => ({ source: "codex", model: "plain", session: `s${i % 9}`, extId: `long-${i}`,
    // Many calls share a time, so a part can end between two of them.
    at: new Date(NOW - 3600000 + Math.floor(i / 7) * 1000).toISOString(), input: 1000 + i, cached: 0, output: 1 }));
  const world = open(t, calls);
  const since = new Date(NOW - 3600000).toISOString();
  const same = rows => assert.deepEqual(rows.map(({ id: _id, ...row }) => row), world.ledger.plannerRows(since, true).calls.map(row => ({ ...row })));
  let turns = 0;
  let done = false;
  const tick = () => { if (!done) { turns++; setImmediate(tick); } };
  setImmediate(tick);
  same(await world.ledger.plannerCalls(since));
  assert.ok(turns >= 2, `${turns} turns`);
  // One change, then a change in every turn.
  setImmediate(() => world.ledger.insert(sessions(["new"], NOW - 3000000)));
  same(await world.ledger.plannerCalls(since));
  let n = 0;
  const write = () => { if (!done) { world.ledger.insert(sessions([`more-${n++}`], NOW - 3000000)); setImmediate(write); } };
  setImmediate(write);
  const rows = await world.ledger.plannerCalls(since);
  done = true;
  same(rows);
});
