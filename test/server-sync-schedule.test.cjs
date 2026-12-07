"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { page, APP } = require("./page.cjs");
const { autoSyncMinutes, createServerSyncSchedule, serverSyncPace, validServerSyncPace } = require("../desktop/server-sync-schedule.cjs");

const MINUTE = 60000;
const turn = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, ids, saved) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const servers = new Map(ids.map(id => [id, { files: 0 }]));
  const starts = [];
  const schedule = createServerSyncSchedule({
    pace: serverSyncPace(saved),
    getServer: id => servers.get(id),
    onChange() {},
    onError: assert.fail,
    copy(id) {
      const job = Promise.withResolvers();
      starts.push({ id, done(files, error = null) {
        Object.assign(servers.get(id) ?? {}, { files, error });
        job.resolve();
      } });
      return job.promise;
    },
  });
  t.after(() => schedule.close());
  return { schedule, servers, starts, tick: minutes => t.mock.timers.tick(minutes * MINUTE) };
}

test("Auto waits five or thirty minutes from each server's completion", async t => {
  const { schedule, servers, starts, tick } = fixture(t, ["busy", "idle"], "auto");
  schedule.start(servers.keys());
  const busy = schedule.request("busy");
  assert.equal(schedule.request("busy"), busy);
  assert.deepEqual(starts.map(start => start.id), ["busy", "idle"]);

  tick(60);
  assert.equal(starts.length, 2);
  starts[0].done(2);
  starts[1].done(0);
  await turn();
  assert.deepEqual([...servers.values()].map(autoSyncMinutes), [5, 30]);
  tick(4);
  assert.equal(starts.length, 2);
  tick(1);
  assert.equal(starts[2].id, "busy");
  tick(24);
  assert.equal(starts.length, 3);
  tick(1);
  assert.equal(starts[3].id, "idle");
  starts[2].done(0);
  starts[3].done(4, "Failed");
  await turn();
  assert.deepEqual([...servers.values()].map(autoSyncMinutes), [30, 30]);
  tick(29);
  assert.equal(starts.length, 4);
  tick(1);
  assert.deepEqual(starts.slice(4).map(start => start.id), ["busy", "idle"]);
});

for (const [choice, minutes] of [["5min", 5], ["30min", 30], ["hour", 60]]) {
  test(`${choice} keeps startup and uses its fixed pace after a copy`, async t => {
    const { schedule, starts, tick } = fixture(t, ["box"], choice);
    schedule.start(["box"]);
    assert.equal(starts.length, 1);
    starts[0].done(1);
    await turn();
    tick(minutes - 1);
    assert.equal(starts.length, 1);
    tick(1);
    assert.equal(starts.length, 2);
  });
}

test("Manual skips startup and timers, and still allows explicit requests", async t => {
  const { schedule, starts, tick } = fixture(t, ["box"], "manual");
  schedule.start(["box"]);
  tick(60);
  assert.equal(starts.length, 0);
  const request = schedule.request("box");
  assert.equal(starts.length, 1);
  starts[0].done(2);
  await request;
  tick(60);
  assert.equal(starts.length, 1);
  schedule.setPace("5min", ["box"]);
  tick(4);
  assert.equal(starts.length, 1);
  schedule.setPace("manual", ["box"]);
  tick(60);
  assert.equal(starts.length, 1);
});

test("six servers share four slots and wait in order without duplicate copies", async t => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  const { schedule, starts } = fixture(t, ids, "auto");
  schedule.start(ids);
  assert.deepEqual(starts.map(start => start.id), ids.slice(0, 4));
  const waiting = schedule.request("e");
  assert.equal(schedule.request("e"), waiting);
  starts[1].done(1);
  await turn();
  assert.deepEqual(starts.map(start => start.id), ids.slice(0, 5));
  starts[4].done(1);
  await waiting;
  assert.deepEqual(starts.map(start => start.id), ids);
});

test("Manual cancels queued automatic work and keeps a queued Sync now", async t => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  const { schedule, starts, tick } = fixture(t, ids, "auto");
  schedule.start(ids);
  const manual = schedule.request("f");
  schedule.setPace("manual", ids);
  starts[0].done(1);
  await turn();
  assert.deepEqual(starts.map(start => start.id), ["a", "b", "c", "d", "f"]);
  starts[4].done(1);
  await manual;
  tick(60);
  assert.equal(starts.length, 5);
});

test("removal and shutdown stop waiting work and prevent rearming", async t => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  const { schedule, servers, starts, tick } = fixture(t, ids, "auto");
  schedule.start(ids);
  schedule.remove("e");
  servers.delete("e");
  schedule.remove("a");
  servers.delete("a");
  assert.equal(schedule.has("a"), true);
  assert.equal(schedule.has("e"), false);
  const waiting = schedule.request("f");
  schedule.close();
  starts[0].done(1);
  await waiting;
  tick(60);
  assert.deepEqual(starts.map(start => start.id), ["a", "b", "c", "d"]);
});

test("Settings shows the current Auto pace for each server and sends the selected choice", async () => {
  const { get, harbor, window } = page();
  vm.runInNewContext(APP, window);
  const settings = { serverSyncEvery: "auto" };
  const servers = [
    { id: "busy", host: "busy", autoSyncMinutes: 5 },
    { id: "idle", host: "idle", autoSyncMinutes: 30 },
  ];
  window.app.state = { settings, servers };
  window.app.renderSettings();
  const serverNotes = () => get("servers").children.map(row => row.children[0].children[2]?.textContent);
  assert.deepEqual(serverNotes(), ["Auto (now: every 5 minutes)", "Auto (now: every 30 minutes)"]);
  assert.equal(get("server-sync-auto").textContent, "Auto (5 or 30 minutes)");
  servers.pop();
  window.app.renderSettings();
  assert.equal(get("server-sync-auto").textContent, "Auto (now: every 5 minutes)");

  harbor.setSetting = async (key, value) => { settings[key] = value; };
  const select = get("server-sync-every");
  select.value = "manual";
  select.listeners.change[0]({ target: select });
  await turn();
  window.app.renderSettings();
  assert.equal(settings.serverSyncEvery, "manual");
  assert.deepEqual(serverNotes(), [undefined]);
});

test("unknown saved values use Auto and cannot be selected", async t => {
  for (const invalid of [undefined, null, 5, ["auto"], "toString", "bad"]) {
    assert.equal(serverSyncPace(invalid), "auto");
    assert.equal(validServerSyncPace(invalid), false);
  }
  const { schedule, starts, tick } = fixture(t, ["box"], "bad");
  schedule.start(["box"]);
  starts[0].done(2);
  await turn();
  tick(4);
  assert.equal(starts.length, 1);
  tick(1);
  assert.equal(starts.length, 2);
});
