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
  stub.window.drawLimits({ limits: {}, accounts: [], staleLimits: {
    codex: [{ seat: null, origin: "log", observedAt, windows: ["5 hour"] }],
    claude: [{ seat: null, origin: "claude-app", observedAt, windows: ["weekly"] }],
    copilot: [{ seat: null, origin: "log", observedAt, windows: ["premium requests"] }],
  } });
  const nodes = node => [node, ...node.children.flatMap(child => typeof child === "object" ? nodes(child) : [])];
  const text = nodes(stub.get("limit-list")).map(node => node.textContent).join(" ");
  assert.match(text, /Stale/);
  assert.match(text, /This computer: 5 hour limit has reset since the last reading 6 h ago\./);
  assert.match(text, /This computer: weekly limit has reset since the last reading 6 h ago\./);
  assert.match(text, /This computer: AI credits limit has reset since the last reading 6 h ago\./);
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
  const code = main.slice(main.indexOf("function staleLimitView("), main.indexOf("\nasync function state(range)"));
  const view = vm.runInNewContext(code + "\nstaleLimitView", { ledger, statusline, directory: dataDir,
    homes: [{ ...home, kind: "claude" }], homeSeats: new Map([[claudeDir, { seat: live.claude.seat }]]) });
  const result = view(new Date(now), live);
  assert.deepEqual(Array.from(result.claude, row => Array.from(row.windows)), [["5 hour"]]);
  const { page, APP } = require("./page.cjs");
  const stub = page();
  vm.runInNewContext(APP + `\n;globalThis.drawLimits = value => { state = { limitSources: LIMIT_SOURCES, ...value }; renderWindowUse = () => {}; renderSwitch = () => {}; renderLimits(); };`, Object.assign(stub.window, { LIMIT_SOURCES }));
  stub.window.drawLimits({ limits: {}, accounts: [], staleLimits: result });
  const nodes = node => [node, ...node.children.flatMap(child => typeof child === "object" ? nodes(child) : [])];
  assert.match(nodes(stub.get("limit-list")).map(node => node.textContent).join(" "), /5 hour limit has reset since the last reading 6 h ago\./);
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
  const code = main.slice(main.indexOf("function staleLimitView("), main.indexOf("\nasync function state(range)"));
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

// The owner's screen: three Claude accounts, old readings from several origins and ages for the same seats.
function staleFixture(t) {
  const vm = require("node:vm");
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8");
  const code = main.slice(main.indexOf("function staleLimitView("), main.indexOf("\nasync function state(range)"));
  const now = Date.now();
  const ago = hours => new Date(now - hours * 3600000).toISOString();
  const homes = [{ kind: "claude", dir: "/personal", isDefault: true }, { kind: "claude", dir: "/work" }, { kind: "claude", dir: "/red" }];
  const homeSeats = new Map([["/personal", { seat: "personal" }], ["/work", { seat: "work" }], ["/red", { seat: "red" }]]);
  const ledgerStale = [
    { seat: null, origin: "claude-app", observedAt: ago(96), windows: ["5 hour"] },
    { seat: "personal", origin: "claude-cache", observedAt: ago(16), windows: ["5 hour"] },
    { seat: "work", origin: "statusline", observedAt: ago(48), windows: ["5 hour"] },
  ];
  const bridge = [{ folder: "/work", observedAt: ago(8), windows: ["5 hour"] }, { folder: "/red", observedAt: ago(8), windows: ["5 hour"] }];
  const view = vm.runInNewContext(code + "\nstaleLimitView", { homes, homeSeats, directory: "/data",
    ledger: { staleLimits: () => ({ claude: ledgerStale.map(row => ({ ...row })), codex: [] }) },
    statusline: { readStale: () => bridge } });
  return { view: limits => JSON.parse(JSON.stringify(view(new Date(now), limits))), ago, now };
}

function drawCard(value) {
  const vm = require("node:vm");
  const { page, APP } = require("./page.cjs");
  const stub = page();
  vm.runInNewContext(APP + `\n;globalThis.drawLimits = value => { state = { limitSources: LIMIT_SOURCES, ...value }; renderWindowUse = () => {}; renderSwitch = () => {}; renderLimits(); };`, Object.assign(stub.window, { LIMIT_SOURCES }));
  stub.window.drawLimits(value);
  const textOf = node => typeof node === "string" ? node : [node.textContent || "", ...(node.children ?? []).map(textOf)].join(" ");
  const card = stub.get("limit-list").children[0];
  return { card, textOf, rows: card.children.filter(node => node.className === "seat") };
}

const ACCOUNTS = [
  { kind: "claude", isDefault: true, label: "default", seats: [{ seat: "personal", orgName: "Personal", orgType: "claude_max" }] },
  { kind: "claude", label: "work", added: true, seats: [{ seat: "work", orgName: "rtCamp", seatTier: "team_standard" }] },
  { kind: "claude", label: "red", added: true, seats: [{ seat: "red", orgName: "rtCamp RED Team", seatTier: "team_standard" }] },
];
const weekly = { name: "weekly", usedPercent: 20, windowMinutes: 10080, resetsAt: null };

test("each seat and window keeps only its newest old reading across origins", () => {
  const { view, ago } = staleFixture();
  const stale = view({ claude: { kind: "none", windows: [], bySeat: [] } });
  assert.deepEqual(stale.claude.map(({ seat, observedAt, windows }) => ({ seat, observedAt, windows })), [
    { seat: "personal", observedAt: ago(16), windows: ["5 hour"] },
    { seat: "work", observedAt: ago(8), windows: ["5 hour"] },
    { seat: "red", observedAt: ago(8), windows: ["5 hour"] },
  ]);
  // A newer live window for the seat still hides its old reading, and the older duplicate never comes back.
  const live = { kind: "none", windows: [], bySeat: [{ seat: "work", observedAt: ago(1), windows: [{ name: "5 hour" }] }] };
  assert.deepEqual(view({ claude: live }).claude.map(row => row.seat), ["personal", "red"]);
  // A seatless live row is the default folder's, so it hides the default seat's old reading too.
  const home = { kind: "none", windows: [], bySeat: [{ seat: null, observedAt: ago(1), windows: [{ name: "5 hour" }] }] };
  assert.deepEqual(view({ claude: home }).claude.map(row => row.seat), ["work", "red"]);
});

test("an old reading shows once inside its own seat row and never draws a bar", () => {
  const { ago } = staleFixture();
  const limits = { claude: { kind: "actual", seat: null, windows: [weekly], bySeat: [
    { seat: null, origin: "claude-app", observedAt: ago(1), windows: [weekly] },
    { seat: "work", origin: "statusline", observedAt: ago(1), windows: [weekly] },
  ] } };
  const staleLimits = { claude: [
    { seat: "personal", origin: "claude-cache", observedAt: ago(16), windows: ["5 hour"] },
    { seat: "work", origin: "statusline", observedAt: ago(8), windows: ["5 hour", "weekly"] },
    { seat: "red", origin: "statusline", observedAt: ago(8), windows: ["5 hour"] },
  ] };
  const { card, rows, textOf } = drawCard({ limits, accounts: ACCOUNTS, staleLimits });
  assert.equal(rows.length, 2);
  // The default folder's row has no seat, and its seat's old reading still lands in it.
  assert.match(textOf(rows[0]), /5 hour limit has reset since the last reading 16 h ago\./);
  assert.match(textOf(rows[1]), /5 hour and weekly limits have reset since the last reading 8 h ago\./);
  assert.doesNotMatch(textOf(rows[1]), /Statusline.*Statusline/);
  // red has no live row, so its line stays at the card bottom with the seat name.
  const bottom = card.children.filter(node => node.className === "note").map(textOf);
  assert.deepEqual(bottom.filter(text => /reset since/.test(text)), ["red · rtCamp RED Team · Team Standard: 5 hour limit has reset since the last reading 8 h ago."]);
  assert.equal(textOf(card).match(/reset since/g).length, 3);
  // Only the live weekly bars are drawn: an old 5 hour window never gets one.
  const windows = node => [node, ...(node.children ?? []).filter(child => typeof child === "object").flatMap(windows)];
  assert.ok(!windows(card).some(node => node.className === "window" && /5 hour/.test(textOf(node))));
  assert.deepEqual(alertsToSend(limits, [80], {}, [["claude", "Claude"]]).send, []);
});

test("a seatless old reading lands in the default seat's row", () => {
  const { ago } = staleFixture();
  const limits = { claude: { kind: "actual", seat: "personal", windows: [weekly], bySeat: [
    { seat: "personal", origin: "claude-cache", observedAt: ago(1), windows: [weekly] },
    { seat: "work", origin: "statusline", observedAt: ago(1), windows: [weekly] },
  ] } };
  const staleLimits = { claude: [{ seat: null, origin: "claude-app", observedAt: ago(96), windows: ["5 hour"] }] };
  const { card, rows, textOf } = drawCard({ limits, accounts: ACCOUNTS, staleLimits });
  assert.match(textOf(rows[0]), /5 hour limit has reset since the last reading 4 days ago\./);
  assert.doesNotMatch(textOf(rows[1]), /reset since/);
  assert.equal(textOf(card).match(/reset since/g).length, 1);
});
