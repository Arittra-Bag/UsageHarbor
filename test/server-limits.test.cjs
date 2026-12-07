"use strict";

const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const { alertsToSend, alertTitle, alertBody, alertTimeFormatter } = require("../desktop/alerts.cjs");
const { runImport } = require("../desktop/importers/host.cjs");
const { serverAlertRows, serverLimitTracker } = require("../desktop/importers/server-limits.cjs");
const { openLedger } = require("../desktop/ledger.cjs");
const remote = require("../desktop/remote.cjs");
const { LIMIT_SOURCES, serverLimitKey } = require("../desktop/sources.cjs");
const { APP, page } = require("./page.cjs");

const iso = value => new Date(value).toISOString();
const limitsFor = servers => servers.map(server => ({ id: server.id, label: remote.labelOf(server) }));

function rollout(root, session, now, reset, percents) {
  const path = join(root, ".codex", "sessions");
  mkdirSync(path, { recursive: true });
  const lines = [
    { type: "session_meta", payload: { id: session, creator_account_id: "same-fixture-seat", cwd: "/fixture/project" } },
    { type: "turn_context", payload: { model: "fixture-model" } },
    ...percents.map((used_percent, i) => ({ timestamp: iso(now - (3 - i) * 60000), type: "event_msg", payload: { type: "token_count",
      rate_limits: { primary: { used_percent, window_minutes: 300, resets_at: reset / 1000 }, plan_type: "fixture-plan" },
      info: { total_token_usage: { input_tokens: (i + 1) * 10, output_tokens: i + 1, total_tokens: (i + 1) * 11 } },
    } })),
  ];
  const file = join(path, `${session}.jsonl`);
  writeFileSync(file, `${lines.map(line => JSON.stringify(line)).join("\n")}\n`);
  return file;
}

test("existing mirrors recover their quota without becoming local accounts or changing plan spend", async t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-server-limits-"));
  const file = join(dir, "ledger.sqlite");
  let ledger = openLedger(file);
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  ledger.setPricer(() => ({ cost: 1 }));
  ledger.setPlan("openai", 20);
  const now = new Date();
  const reset = Math.floor((+now + 3 * 3600000) / 1000) * 1000;
  const home = join(dir, "home");
  const mirror = join(dir, "remote");
  const servers = ["devbox", "buildbox"].map(host => ({ id: remote.hostId(host), host }));
  rollout(home, "local", +now, reset, [81, 82]);
  const files = [rollout(join(mirror, servers[0].id), "dev", +now, reset, [30, 87, 87]),
    rollout(join(mirror, servers[1].id), "build", +now, reset, [83, 91])];
  await runImport({ home, env: {}, platform: process.platform, state: {}, extraRoots: remote.extraRoots(mirror, servers),
    onBatch: batch => ledger.commitImport({ ...batch, limits: { codex: (batch.limits?.codex ?? []).filter(reading => !reading.account) } }) });

  const report = () => ledger.report({ now, days: 30, timeZone: "UTC" });
  const original = report();
  const originalSeats = ledger.seats();
  const planner = () => ledger.plannerRows(iso(+now - 3600000), true).readings;
  const originalPlanner = planner();
  assert.equal(original.totals.calls, 7);
  assert.equal(original.plans.openai.monthly, 20);
  assert.deepEqual(ledger.serverLimits(limitsFor(servers), now).codex, []);

  const main = readFileSync(join(__dirname, "../desktop/main.cjs"), "utf8");
  const code = main.slice(main.indexOf("function runImporter(only)"), main.indexOf("\n// A full read asked for"));
  const context = { ledger, remote, remoteDir: () => mirror, scanHome: home, process: { platform: process.platform, env: {} },
    settings: { sources: {}, servers, extraFolders: [] }, homeSeats: new Map(), homes: [], notify() {}, checkAlerts() {},
    ledgerSnapshots: { invalidateSources() {} }, fullRunning: false, importRun: null, importProgress: null, lastUpdate: null,
    runImport, files,
  };
  await vm.runInNewContext(`${code}\nrunImporter(files)`, context);
  assert.deepEqual(report(), original);
  assert.deepEqual(planner(), originalPlanner);
  assert.deepEqual(ledger.seats(), originalSeats);
  ledger.close();
  ledger = openLedger(file);
  const readings = ledger.serverLimits(limitsFor(servers), now);
  assert.deepEqual(readings.codex.map(reading => [reading.label, reading.seat, reading.plan, reading.windows[0].usedPercent]),
    [["devbox", null, null, 87], ["buildbox", null, null, 91]]);
  assert.equal(readings.codex[0].observedAt, iso(+now - 60000));
  assert.deepEqual(ledger.serverLimits(limitsFor(servers), new Date(reset)).codex, []);
  assert.deepEqual(ledger.serverLimits([], now).codex, []);

  const names = [["codex", "Codex"]];
  const alertRows = serverAlertRows(readings, names);
  const inputs = { ...ledger.limits(now), ...Object.fromEntries(alertRows.map(([source, , reading]) => [source, reading])) };
  const labels = [...names, ...alertRows];
  const keys = ["codex", ...servers.map(server => serverLimitKey("codex", server.id))].map(source => `${source}|5 hour|${reset}`);
  const thresholds = alerted => alertsToSend(inputs, [80], alerted, labels);
  const warnings = alerted => alertsToSend(inputs, [], alerted, labels, true, "auto",
    (source, seat, window) => ledger.hasLimitReadings(source, seat, window, now));
  assert.deepEqual(Object.keys(thresholds({}).alerted), keys);
  assert.deepEqual(thresholds({ [keys[0]]: 80 }).send.map(alert => alertTitle(alert)),
    ["Codex on devbox 5 hour limit at 87%", "Codex on buildbox 5 hour limit at 91%"]);
  const runOut = warnings({ [keys[2]]: 1 });
  assert.deepEqual(Object.keys(runOut.alerted), keys);
  assert.deepEqual(runOut.send.map(alert => alertTitle({ ...alert, runOutOnly: true })), ["Codex on devbox 5 hour limit may run out before it resets"]);
  assert.match(alertBody(runOut.send[0], alertTimeFormatter()), /before it resets/);
  assert.deepEqual(warnings(runOut.alerted).send, []);
});

test("the server tracker keeps earlier progress for each active window across repeated observations", () => {
  const tracker = serverLimitTracker();
  const now = Date.UTC(2026, 11, 1, 12);
  const primaryReset = now / 1000 + 10800;
  const secondaryReset = now / 1000 + 345600;
  const offer = (minute, primary, secondary, reset = primaryReset) => tracker.offer("devbox", {
    at: iso(now + minute * 60000), primary: { used_percent: primary, window_minutes: 300, resets_at: reset },
    secondary: { used_percent: secondary, window_minutes: 10080, resets_at: secondaryReset },
  });
  offer(-3, 30, 40, primaryReset + 15);
  offer(-2, 87, 40);
  offer(-1, 87, 90, primaryReset + 15);
  offer(0, 87, 90);
  assert.deepEqual(tracker.take().map(value => value.at), [-3, -2, 0].map(minute => iso(now + minute * 60000)));

  offer(179, 87, 90);
  offer(181, 10, 91, primaryReset + 18000);
  offer(182, 10, 92, primaryReset + 18000);
  assert.deepEqual(tracker.take().map(value => value.at), [181, 182].map(minute => iso(now + minute * 60000)));

  for (const minute of [200, 206, 212]) offer(minute, 10, 92, primaryReset + 18000);
  assert.deepEqual(tracker.take().map(value => value.at), [200, 212].map(minute => iso(now + minute * 60000)));
});

test("a malformed rollout quota cannot discard earlier valid readings in the first import", async t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-malformed-server-limits-"));
  const ledger = openLedger(":memory:");
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const reset = Math.floor((now + 3 * 3600000) / 1000) * 1000;
  const server = { id: remote.hostId("devbox"), host: "devbox" };
  const mirror = join(dir, "remote");
  const file = rollout(join(mirror, server.id), "dev", now, reset, [30, 87, 94]);
  const lines = readFileSync(file, "utf8").trimEnd().split("\n");
  const malformed = JSON.parse(lines.pop());
  malformed.payload.rate_limits.primary.resets_at = 9e15;
  writeFileSync(file, `${[...lines, JSON.stringify(malformed)].join("\n")}\n`);

  await runImport({ home: join(dir, "home"), env: {}, platform: process.platform,
    extraRoots: remote.extraRoots(mirror, [server]).map(root => ({ ...root, server: server.id })),
    onBatch: batch => ledger.commitImport(batch) });
  const [limit] = ledger.serverLimits(limitsFor([server]), new Date(now)).codex;
  assert.equal(limit?.observedAt, iso(now - 120000));
  assert.equal(limit.windows[0].usedPercent, 87);
  assert.equal(ledger.hasLimitReadings(serverLimitKey("codex", server.id), null, limit.windows[0], new Date(now)), true);
  assert.deepEqual(ledger.plannerRows(iso(now - 3600000), true).readings, []);
});

test("out-of-range server timestamps, resets and window lengths leave the last valid quota intact", t => {
  const ledger = openLedger(":memory:");
  t.after(() => ledger.close());
  const now = Date.now();
  const server = remote.hostId("devbox");
  const primary = { used_percent: 86, window_minutes: 300, resets_at: Math.floor((now + 3600000) / 1000) };
  const reading = { server, at: now - 5000, primary };
  ledger.commitImport({ limits: { codex: [
    reading,
    { ...reading, at: 9e15, primary: { ...primary, used_percent: 99 } },
    { ...reading, at: now - 4000, primary: { ...primary, resets_at: 9e15 } },
    { ...reading, at: now - 3000, primary: { ...primary, resets_at: -9e12 } },
    { ...reading, at: now - 2000, windows: [{ usedPercent: 99, windowMinutes: 300, resetsAt: 9e15 }] },
    { ...reading, at: now - 1000, primary: { ...primary, window_minutes: 9e15 } },
  ] } });
  const [limit] = ledger.serverLimits([{ id: server, label: "devbox" }], new Date(now)).codex;
  assert.equal(limit.observedAt, iso(reading.at));
  assert.equal(limit.windows[0].usedPercent, 86);
});

test("a server by itself shows a labelled quota bar, pace and run-out time", () => {
  const stub = page();
  const create = stub.document.createElement;
  stub.document.createElement = tag => {
    const node = create(tag);
    node.attrs = {};
    node.setAttribute = (name, value) => { node.attrs[name] = value; };
    return node;
  };
  vm.runInNewContext(APP + `\n;globalThis.draw = value => { state = value; renderWindowUse = () => {}; renderSwitch = () => {}; renderLimits(); renderServerLimits(); };`, stub.window);
  const now = Date.now();
  const label = "m".repeat(63);
  const serverLimits = { codex: [{ server: remote.hostId(label), label, observedAt: iso(now),
    windows: [{ name: "5 hour", usedPercent: 86, windowMinutes: 300, resetsAt: iso(now + 3 * 3600000), runOutAt: iso(now + 600000) }] }] };
  stub.window.draw({ serverLimits, limitSources: LIMIT_SOURCES });
  assert.equal(stub.get("limits").hidden, false);
  const list = stub.get("limit-list");
  assert.equal(list.children.length, 1);
  assert.equal(list.querySelector(".server-limit-name")?.textContent, `Codex on ${label}`);
  const css = readFileSync(join(__dirname, "../desktop/app.css"), "utf8");
  const nameRule = css.match(/\.server-limit-name\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.match(nameRule, /min-width:\s*0;/);
  assert.match(nameRule, /overflow-wrap:\s*anywhere;/);
  const track = list.querySelector(".track");
  assert.equal(track.attrs["aria-label"], `Codex on ${label} 5 hour limit`);
  assert.equal(track.attrs["aria-valuenow"], "86");
  assert.ok(track.querySelector(".pace-mark"));
  const notes = list.querySelectorAll(".note").map(node => node.textContent).join(" ");
  assert.match(notes, /Even pace: \d+%\./);
  assert.match(notes, /At this pace you reach 100%/);
  assert.doesNotMatch(notes, /Plan spend/);
});
