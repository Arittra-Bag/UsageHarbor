"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync, readFileSync, writeFileSync, utimesSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { openLedger } = require("../desktop/ledger.cjs");
const { alertsToSend } = require("../desktop/alerts.cjs");
const { LIMIT_SOURCES } = require("../desktop/sources.cjs");

test("old per-seat windows are shown separately from live limits and alerts", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-freshness-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const at = new Date(now - 6 * 3600000).toISOString();
  ledger.setLimit("codex", { at, seat: "fixture-seat", origin: "log", windows: [
    { name: "5 hour", usedPercent: 99, windowMinutes: 300, resetsAt: null },
    { name: "weekly", usedPercent: 20, windowMinutes: 10080, resetsAt: null },
  ] });
  const live = ledger.limits(new Date(now));
  assert.deepEqual(live.codex.windows.map(w => w.name), ["weekly"]);
  assert.deepEqual(ledger.staleLimits(new Date(now)).codex.map(({ origin, observedAt, windows }) => ({ origin, observedAt, windows })),
    [{ origin: "log", observedAt: at, windows: ["5 hour"] }]);
  assert.deepEqual(alertsToSend(live, [80], {}, [["codex", "Codex"]]).send, []);
  assert.deepEqual(ledger.staleLimits(new Date(now - 2 * 3600000)).codex, []);
});

test("the limit card labels an old reading even when no live limit remains", () => {
  const vm = require("node:vm");
  const { page, APP } = require("./page.cjs");
  const stub = page();
  vm.runInNewContext(APP + `\n;globalThis.drawLimits = value => { state = { limitSources: LIMIT_SOURCES, ...value }; renderWindowUse = () => {}; renderSwitch = () => {}; renderLimits(); };`, Object.assign(stub.window, { LIMIT_SOURCES }));
  const observedAt = new Date(Date.now() - 6 * 3600000).toISOString();
  stub.window.drawLimits({ limits: {}, accounts: [], staleLimits: { codex: [{ seat: null, origin: "log", observedAt, windows: ["5 hour"] }] } });
  const nodes = node => [node, ...node.children.flatMap(child => typeof child === "object" ? nodes(child) : [])];
  const text = nodes(stub.get("limit-list")).map(node => node.textContent).join(" ");
  assert.match(text, /Stale/);
  assert.match(text, /5 hour.*Logs.*6 h ago is stale/);
});


test("bridge consent exposes sanitized expired windows without changing the ledger", t => {
  const statusline = require("../desktop/statusline.cjs");
  const dir = mkdtempSync(join(tmpdir(), "harbor-bridge-freshness-"));
  const claudeDir = join(dir, "account");
  const dataDir = join(dir, "app");
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const home = { dir: claudeDir, isDefault: true };
  assert.deepEqual(statusline.readStale(dataDir, [home]), []);
  statusline.install({ claudeDir, dataDir, platform: "darwin" });
  const id = JSON.parse(readFileSync(join(claudeDir, "settings.json"))).statusLine.command.split(" ").at(-1);
  const file = join(dataDir, "statusline", `latest-${id}.json`);
  const now = Date.now();
  const at = new Date(now - 6 * 3600000);
  writeFileSync(file, JSON.stringify({ transcript_path: join(claudeDir, "projects", "fixture", "session.jsonl"), rate_limits: {
    five_hour: { used_percentage: 99, resets_at: Math.floor((now + 3600000) / 1000) },
    seven_day: { used_percentage: 10, resets_at: Math.floor((now + 3600000) / 1000) },
  } }));
  utimesSync(file, at, at);
  const [reading] = statusline.readLatest(dataDir, now);
  assert.deepEqual(reading.windows.map(window => window.name), ["weekly"]);
  const stale = statusline.readStale(dataDir, [home], now);
  assert.deepEqual(stale.map(row => row.windows), [["5 hour"]]);
  assert.deepEqual(stale.map(({ folder, observedAt, ...metadata }) => metadata), [{ windows: ["5 hour"] }]);
  ledger.setLimit("claude", { ...reading, seat: "fixture-seat" });
  const live = ledger.limits(new Date(now));
  assert.deepEqual(live.claude.windows.map(window => window.name), ["weekly"]);
  const vm = require("node:vm");
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8");
  const code = main.slice(main.indexOf("function staleLimitView("), main.indexOf("\nfunction state(range)"));
  const view = vm.runInNewContext(code + "\nstaleLimitView", { ledger, statusline, directory: dataDir,
    homes: [{ ...home, kind: "claude" }], homeSeats: new Map([[claudeDir, { seat: live.claude.seat }]]) });
  const result = view(new Date(now), live);
  assert.deepEqual(Array.from(result.claude, row => Array.from(row.windows)), [["5 hour"]]);
  const { page, APP } = require("./page.cjs");
  const stub = page();
  vm.runInNewContext(APP + `\n;globalThis.drawLimits = value => { state = { limitSources: LIMIT_SOURCES, ...value }; renderWindowUse = () => {}; renderSwitch = () => {}; renderLimits(); };`, Object.assign(stub.window, { LIMIT_SOURCES }));
  stub.window.drawLimits({ limits: {}, accounts: [], staleLimits: result });
  const nodes = node => [node, ...node.children.flatMap(child => typeof child === "object" ? nodes(child) : [])];
  assert.match(nodes(stub.get("limit-list")).map(node => node.textContent).join(" "), /5 hour.*Statusline.*stale/);
  assert.deepEqual(ledger.plannerRows(new Date(now - 24 * 3600000).toISOString(), true).readings.map(row => row.name), ["weekly"]);
  assert.deepEqual(statusline.readStale(dataDir, [home], now + 2 * 3600000)[0].windows, ["5 hour", "weekly"]);
  statusline.uninstall({ claudeDir, dataDir });
  assert.deepEqual(statusline.readStale(dataDir, [home], now), []);
});

test("rereading a bridge snapshot cannot erase its original windows or add history", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-same-time-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const at = new Date(now).toISOString();
  const windows = [{ name: "5 hour", usedPercent: 33, windowMinutes: 300 }, { name: "weekly", usedPercent: 40, windowMinutes: 10080 }];
  ledger.setLimit("claude", { at, seat: "fixture-seat", windows });
  ledger.setLimit("claude", { at, seat: "fixture-seat", windows: [windows[1]] });
  assert.deepEqual(ledger.limits(new Date(now)).claude.windows.map(w => w.name), ["5 hour", "weekly"]);
  assert.deepEqual(ledger.plannerRows(new Date(now - 3600000).toISOString(), true).readings.map(row => row.name), ["5 hour", "weekly"]);
});

test("bridge metadata stays with its authorized folder, yields to newer limits and never alerts", t => {
  const statusline = require("../desktop/statusline.cjs");
  const vm = require("node:vm");
  const dir = mkdtempSync(join(tmpdir(), "harbor-bridge-seats-"));
  const dataDir = join(dir, "app");
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const homes = ["first", "second"].map((name, index) => ({ kind: "claude", dir: join(dir, name), isDefault: index === 0 }));
  const homeSeats = new Map();
  for (const [index, home] of homes.entries()) {
    const seat = ledger.upsertSeat({ seat: `fixture-${index}`, source: "claude", account: index ? "second" : null });
    homeSeats.set(home.dir, { seat });
    statusline.install({ claudeDir: home.dir, dataDir, platform: "darwin" });
    const id = JSON.parse(readFileSync(join(home.dir, "settings.json"))).statusLine.command.split(" ").at(-1);
    const file = join(dataDir, "statusline", `latest-${id}.json`);
    writeFileSync(file, JSON.stringify({ transcript_path: join(home.dir, "projects", "fixture", "session.jsonl"), rate_limits: {
      five_hour: { used_percentage: 99, resets_at: Math.floor((now + 3600000) / 1000) },
    } }));
    const at = new Date(now - 6 * 3600000);
    utimesSync(file, at, at);
  }
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8");
  const code = main.slice(main.indexOf("function staleLimitView("), main.indexOf("\nfunction state(range)"));
  const view = vm.runInNewContext(code + "\nstaleLimitView", { ledger, statusline, directory: dataDir, homes, homeSeats });
  const staleSeats = () => Array.from(view(new Date(now), ledger.limits(new Date(now))).claude, row => row.seat).sort();
  assert.deepEqual(staleSeats(), [...homeSeats.values()].map(row => row.seat).sort());
  assert.deepEqual(alertsToSend(ledger.limits(new Date(now)), [80], {}, [["claude", "Claude"]]).send, []);

  statusline.uninstall({ claudeDir: homes[1].dir, dataDir });
  assert.deepEqual(staleSeats(), [homeSeats.get(homes[0].dir).seat]);
  statusline.install({ claudeDir: homes[1].dir, dataDir, platform: "darwin" });
  ledger.setLimit("claude", { at: new Date(now - 60000).toISOString(), seat: "fixture-0", windows: [
    { name: "5 hour", usedPercent: 10, resetsAt: new Date(now + 3600000).toISOString(), windowMinutes: 300 },
  ] });
  assert.deepEqual(staleSeats(), [homeSeats.get(homes[1].dir).seat]);
  assert.deepEqual(alertsToSend(ledger.limits(new Date(now)), [80], {}, [["claude", "Claude"]]).send, []);
});


test("limit cards retain their status labels", () => {
  const vm = require("node:vm");
  const { page, APP } = require("./page.cjs");
  const stub = page();
  vm.runInNewContext(APP + `\n;globalThis.drawLimits = value => { state = { limitSources: LIMIT_SOURCES, ...value }; renderWindowUse = () => {}; renderSwitch = () => {}; renderLimits(); };`, Object.assign(stub.window, { LIMIT_SOURCES }));
  const nodes = node => [node, ...node.children.flatMap(child => typeof child === "object" ? nodes(child) : [])];
  for (const [limit, label] of [
    [{ kind: "none", windows: [] }, "Stale"],
    [{ kind: "estimate", windows: [] }, "Estimated"],
    [{ kind: "actual", usedSince: true, windows: [] }, "Snapshot"],
    [{ kind: "actual", windows: [] }, "Live"],
    [{ kind: "none", windows: [], bySeat: [{ seat: null, windows: [] }] }, "Live"],
  ]) {
    stub.window.drawLimits({ limits: { codex: limit }, accounts: [] });
    assert.ok(nodes(stub.get("limit-list")).some(node => node.textContent === label), label);
  }
});
