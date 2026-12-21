"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { openLedger } = require("../desktop/ledger.cjs");
const { usualTool } = require("../desktop/estimate.cjs");
const { startingStages } = require("../desktop/workload.cjs");
const { createPricer } = require("../desktop/pricing.cjs");
const { plannerStart } = require("../desktop/planner-start.cjs");

const HOUR = 3600000;
const DAY = 24 * HOUR;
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
  const world = { ledger, file: join(folder, "ledger.sqlite"), reads: 0, now: NOW, catalog: catalogOf(2) };
  const read = ledger.plannerCalls;
  ledger.plannerCalls = since => { world.reads++; return read(since); };
  ledger.setPricer(row => createPricer({ catalog: world.catalog, overrides: ledger.prices() })(row));
  ledger.insert(calls);
  const prices = () => ({ price: createPricer({ catalog: world.catalog, overrides: ledger.prices() }), catalog: world.catalog });
  const start = world.start = plannerStart({ days: 30, ledger, prices, now: () => world.now });
  // What each card got before anything was kept.
  world.fresh = () => {
    const usual = usualTool(ledger.plannerRows(new Date(world.now - 30 * DAY).toISOString(), true).calls, prices().price);
    return { estimate: { days: 30, tool: usual?.tool ?? null, accounts: usual?.accounts ?? 0, start: usual?.start ?? null },
      workload: { days: 30, tool: usual?.tool ?? null, accounts: usual?.accounts ?? 0, start: usual && startingStages(usual.rows, prices()) } };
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

test("new usage is never answered from the kept result", async t => {
  const world = open(t, sessions(["a", "b", "c"], NOW));
  assert.equal((await world.check(1)).estimate.start.input, 2000);
  world.ledger.insert(sessions(["d", "e", "f", "g"], NOW - DAY, { input: 7000 }));
  assert.equal((await world.check(2)).estimate.start.input, 7000);
});

test("calls another process adds or deletes are never answered from the kept result", async t => {
  const world = open(t, sessions(["a", "b", "c", "d", "e"], NOW));
  assert.equal((await world.check(1)).estimate.start.input, 3000);
  const other = new DatabaseSync(world.file);
  try {
    // Reading changes nothing.
    other.prepare("SELECT count(*) FROM calls").get();
    await world.check(1);
    other.exec("DELETE FROM calls WHERE session IN ('d', 'e')");
    assert.equal((await world.check(2)).estimate.start.input, 2000);
    other.exec("UPDATE calls SET input = 7000");
    assert.equal((await world.check(3)).estimate.start.input, 7000);
    await world.check(3);
  } finally { other.close(); }
  await world.check(3);
});

test("a typed price changes the ledger, so it and a new price list are never answered from the kept result", async t => {
  // The input grows, so the workload forecast explains what was recorded for as long as the price stays the same.
  const calls = sessions(["a", "b", "c"], NOW).map((row, i) => ({ ...row, input: 1000 * (i % 4 + 1) }));
  const world = open(t, calls);
  const followed = async reads => (await world.check(reads)).estimate.start.gap.followed;
  assert.equal(await followed(1), true);
  world.ledger.savePrice("plain", 100, null, 10);
  assert.equal(await followed(2), false);
  world.ledger.savePrice("plain", null, null, null);
  assert.equal(await followed(3), true);
  world.catalog = catalogOf(50);
  assert.equal(await followed(4), false);
  assert.equal(await followed(4), false);
});

test("a call that leaves the 30 days is gone from the answer within 5 minutes", async t => {
  const MINUTE = 60000;
  // The oldest of these calls leaves the range 10 minutes from now, and the next ones an hour later.
  const old = sessions(["old2", "old1"], NOW - 30 * DAY + 2 * HOUR + 10 * MINUTE, { input: 9000 });
  const world = open(t, [...sessions(["a", "b", "c"], NOW), ...old]);
  const first = await world.check(1);
  assert.equal(first.estimate.start.input, 3000);
  // Nothing has left yet, so the kept answer is still exact.
  world.now = NOW + 9 * MINUTE;
  await world.check(1);
  world.now = NOW + 11 * MINUTE;
  await world.check(2);
  // Kept again until the next call leaves, however long that is.
  world.now = NOW + 69 * MINUTE;
  await world.check(2);
  world.now = NOW + 71 * MINUTE;
  assert.equal((await world.check(3)).estimate.start.input, 2000);
  // A clock set back brings the old calls in again.
  world.now = NOW;
  assert.deepEqual(await world.check(4), first);
});

test("with calls leaving all the time the answer is kept for 5 minutes, and never for a day", async t => {
  const calls = Array.from({ length: 3000 }, (_, i) => ({ source: "codex", model: "plain", session: `s${i % 9}`, extId: `steady-${i}`,
    at: new Date(NOW - 30 * DAY + i * 60000).toISOString(), input: 1000 + i, cached: 0, output: 1 }));
  const world = open(t, calls);
  const { estimate } = await world.check(1);
  world.now = NOW + 4 * 60000;
  assert.equal(await world.start().estimate, estimate);
  assert.equal(world.reads, 1);
  world.now = NOW + 5 * 60000;
  assert.notEqual((await world.check(2)).estimate, estimate);
  world.now = NOW + DAY;
  await world.check(3);
});

test("no usual session is kept too, and a failed read is not", async t => {
  const world = open(t, []);
  assert.deepEqual((await world.check(1)).workload, { days: 30, tool: null, accounts: 0, start: null });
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
  // Also on a failure, or the timers below would keep the test run alive.
  t.after(() => { done = true; });
  const tick = () => { if (!done) { turns++; setImmediate(tick); } };
  setImmediate(tick);
  same(await world.ledger.plannerCalls(since));
  assert.ok(turns >= 2, `${turns} turns`);
  // One change, then a change in every turn.
  setImmediate(() => world.ledger.insert(sessions(["new"], NOW)));
  same(await world.ledger.plannerCalls(since));
  let n = 0;
  const write = () => { if (!done) { world.ledger.insert(sessions([`more-${n++}`], NOW)); setImmediate(write); } };
  setImmediate(write);
  const rows = await world.ledger.plannerCalls(since);
  done = true;
  same(rows);
});

test("both cards learn how many accounts the usual session was picked from", async t => {
  const world = open(t, [...sessions(["a", "b", "c"], NOW), ...sessions(["d", "e", "f"], NOW - DAY, { account: "work" })]);
  const { estimate, workload } = await world.check(1);
  assert.deepEqual([estimate.accounts, workload.accounts], [2, 2]);
});
