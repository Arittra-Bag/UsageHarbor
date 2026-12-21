"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { mkdtempSync, mkdirSync, statSync, realpathSync, readFileSync, writeFileSync, renameSync, rmSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");
const vm = require("node:vm");
const { openLedger } = require("../desktop/ledger.cjs");
const { alertsToSend } = require("../desktop/alerts.cjs");
const { LIMIT_SOURCES } = require("../desktop/sources.cjs");

const hash = id => createHash("sha256").update(id).digest("hex").slice(0, 16);
const tick = () => new Promise(done => setImmediate(done));
const between = (source, start, end) => {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first, `Missing source boundary: ${start}`);
  return source.slice(first, last);
};

test("extra account checks require independent consent and discard revoked answers", async t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-check-accounts-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const windows = usedPercent => [{ name: "5 hour", usedPercent, windowMinutes: 300, resetsAt: new Date(now + 3600000).toISOString() }];
  ledger.upsertSeat({ seat: "fixture-default", source: "codex", account: null, label: "default" });
  ledger.setLimit("codex", { origin: "codex-check", seat: "fixture-default", windows: windows(20) });
  ledger.setLimit("codex", { origin: "log", seat: hash("codex-folder:first"), account: "first", isDefault: false, windows: windows(30) });
  const folders = ["first", "second"].map(name => ({ id: `id-${name}`, source: "codex", path: join(dir, name), label: name }));
  for (const folder of folders) mkdirSync(folder.path);
  const homes = [{ id: "default", kind: "codex", isDefault: true, dir: join(dir, "default") },
    ...folders.map(folder => ({ id: `home-${folder.label}`, kind: "codex", isDefault: false, added: true, dir: folder.path }))];
  const pending = [];
  const logged = [];
  const handlers = {};
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const runner = between(main, "function codexFolderIdentity(", "\n// A symlinked folder");
  const handler = between(main, '  handler("set-codex-folder-check"', '  handler("add-folder"');
  const remove = between(main, '  handler("remove-folder"', '  // Only the path comes back.');
  let clockNow = Date.now();
  class Clock extends Date { static now() { return clockNow; } }
  const context = { ledger, createHash, join, resolve, statSync, realpathSync, AbortController, AbortSignal, Date: Clock, Map, homes,
    settings: { extraFolders: folders }, extraCodexRuns: new Map(), extraCodexStatus: new Map(), extraCodexStartedAt: new Map(), codexSeatStartedAt: new Map(), quitting: new AbortController(),
    homeSeats: new Map([[homes[0].dir, { seat: hash("fixture-default") }]]),
    codexPath: () => "/fixture/codex", checkCodex: input => new Promise(done => pending.push({ input, done })),
    codexLatestStart: require("../desktop/codex-check-schedule.cjs").codexLatestStart, codexCheckDelay: require("../desktop/codex-check-schedule.cjs").codexCheckDelay, codexCheckInterval: require("../desktop/codex-check-schedule.cjs").codexCheckInterval,
    powerMonitor: { isOnBatteryPower: () => false }, notify() {}, errorLog: { write: (...given) => logged.push(given) }, checkAlerts() {}, readAccounts() {}, handler: (name, fn) => { handlers[name] = fn; } };
  Object.assign(context, { directory: dir, readFileSync, writeFileSync, renameSync,
    DEFAULTS: { sources: {}, extraFolders: [] }, remote: {} });
  const settingsCode = between(main, "function readSettings()", "\nfunction applyLoginItem()");
  vm.runInNewContext((main.match(/^const (?:RUN_OUT_WARNINGS|ADVICE_LEVELS) = .*;$/gm) ?? []).join("\n") + "\n" + settingsCode + "\n" + runner + "\n" + handler + "\n" + remove, context);
  const set = handlers["set-codex-folder-check"];
  assert.throws(() => set(true, "default"), /Unknown folder/);
  assert.throws(() => set("yes", "home-first"), /Unknown folder/);
  assert.equal(pending.length, 0);
  set(true, "home-first");
  set(true, "home-first");
  assert.equal(pending.length, 1);
  assert.equal(pending[0].input.codexHome, folders[0].path);
  assert.deepEqual(context.settings.extraFolders.map(folder => !!folder.codexCheck), [true, false]);
  set(true, "home-second");
  assert.equal(pending[1].input.codexHome, folders[1].path);
  set(false, "home-second");
  assert.equal(pending[1].input.signal.aborted, true);
  set(true, "home-second");
  assert.equal(pending.length, 2);
  clockNow += 300000;
  context.runExtraCodexCheck(context.settings.extraFolders[1]);
  assert.equal(pending.length, 3);
  const answer = (id, usedPercent) => ({ origin: "codex-check", observedAt: new Date().toISOString(), planType: "pro",
    account: { id, email: null, workspace: null }, windows: windows(usedPercent), resetCredits: null });
  pending[1].done(answer("fixture-revoked", 99));
  pending[0].done(answer("fixture-first", 40));
  pending[2].done(answer("fixture-second", 50));
  await tick();
  const limits = ledger.limits(new Date());
  assert.equal(limits.codex.seat, hash("fixture-default"));
  assert.deepEqual(limits.codex.bySeat.map(row => row.seat).sort(), ["fixture-default", "fixture-first", "fixture-second"].map(hash).sort());
  assert.ok(!ledger.seats().some(row => row.seat === hash("fixture-revoked")));
  assert.deepEqual(JSON.parse(JSON.stringify(context.settings.extraFolders)).map(folder => folder.codexCheck), [true, true]);
  assert.equal(context.readSettings().extraFolders[0].codexCheckSeat, hash("fixture-first"));
  clockNow += 300000;
  context.runExtraCodexCheck(context.settings.extraFolders[0]);
  pending[3].done(answer("fixture-other", 99));
  await tick();
  assert.equal(context.extraCodexStatus.get("id-first").error, "codex-account-changed");
  assert.equal(context.homeSeats.has(folders[0].path), false);
  assert.equal(context.readSettings().extraFolders[0].codexCheckBlocked, true);
  context.runExtraCodexCheck(context.readSettings().extraFolders[0]);
  assert.equal(pending.length, 4);
  assert.ok(!ledger.seats().some(row => row.seat === hash("fixture-other")));
  set(false, "home-first");
  const afterRevoke = ledger.limits(new Date()).codex.bySeat;
  assert.ok(afterRevoke.some(row => row.seat === hash("codex-folder:first") && row.origin === "log"));
  assert.ok(!afterRevoke.some(row => row.seat === hash("fixture-first")));
  assert.ok(!ledger.plannerRows(new Date(now - 3600000).toISOString(), true).readings.some(row => row.seat === hash("fixture-first")));
  assert.ok(afterRevoke.some(row => row.seat === hash("fixture-second")));
  assert.deepEqual(JSON.parse(JSON.stringify(context.settings.extraFolders)).map(folder => folder.codexCheck), [false, true]);
  assert.deepEqual(JSON.parse(JSON.stringify(context.readSettings().extraFolders)).map(folder => folder.codexCheck), [false, true]);
  clockNow += 300000;
  set(true, "home-first");
  pending[4].done(answer("fixture-default", 45));
  await tick();
  assert.equal(ledger.limits(new Date()).codex.seat, hash("fixture-default"));
  assert.equal(ledger.seats().find(row => row.seat === hash("fixture-default")).account, null);
  set(false, "home-second");
  clockNow += 300000;
  set(true, "home-second");
  pending[5].done(answer(null, 90));
  await tick();
  assert.equal(context.extraCodexStatus.get("id-second").error, "codex-no-account");
  assert.ok(!ledger.limits(new Date()).codex.bySeat.some(row => row.seat === hash("fixture-second")));
  context.runExtraCodexChecks();
  assert.equal(pending.length, 6);
  handlers["remove-folder"]("id-second");
  context.saveSettings({ extraFolders: [...context.settings.extraFolders, { ...folders[1], id: "replacement" }] });
  context.runExtraCodexChecks();
  assert.equal(pending.length, 6);
  assert.equal(context.readSettings().extraFolders.find(folder => folder.id === "replacement").codexCheck, undefined);
  set(false, "home-first");
  clockNow += 300000;
  set(true, "home-first");
  assert.equal(pending.length, 7);
  const moved = folders[0].path + "-old";
  renameSync(folders[0].path, moved);
  mkdirSync(folders[0].path);
  pending[6].done(answer("fixture-replaced", 99));
  await tick();
  assert.ok(!ledger.seats().some(row => row.seat === hash("fixture-replaced")));
  assert.equal(context.extraCodexStatus.get("id-first").error, "codex-home-changed");
  assert.equal(context.readSettings().extraFolders[0].codexCheckError, "codex-home-changed");
  assert.equal(context.homeSeats.has(folders[0].path), false);
  context.extraCodexStatus.delete("id-first");
  context.runExtraCodexChecks();
  assert.equal(pending.length, 7);
  // A Codex that stops early is logged once, by its reason alone, and an error of the app's own once with its message.
  const broken = new Error("database is locked");
  for (const [stopped, written] of [[async () => ({ error: "codex-error", message: "Codex's own words" }), "codex-error"], [async () => { throw broken; }, broken]]) {
    context.checkCodex = stopped;
    set(false, "home-first");
    clockNow += 300000;
    logged.length = 0;
    set(true, "home-first");
    await tick();
    assert.equal(context.extraCodexStatus.get("id-first").error, "codex-error");
    assert.deepEqual(logged, [["Codex check (added folder)", written]]);
  }
});

test("account controls name the chosen folder and leave other folders off", async () => {
  const { page, APP } = require("./page.cjs");
  const stub = page();
  const calls = [];
  stub.harbor.setCodexFolderCheck = async (...args) => { calls.push(args); };
  vm.runInNewContext(APP + `\n;globalThis.drawAccounts = value => { state = value; renderAccounts(); };`, stub.window);
  const accounts = ["first", "second"].map(name => ({ id: `home-${name}`, kind: "codex", label: name,
    dir: `/fixture/${name}`, isDefault: false, added: true, found: true, seats: [], codexCheck: false }));
  stub.window.drawAccounts({ accounts, codexCheck: { enabled: false }, sources: [] });
  const nodes = node => [node, ...node.children.flatMap(child => typeof child === "object" ? nodes(child) : [])];
  const buttons = nodes(stub.get("account-list")).filter(node => node.textContent === "Check limits");
  assert.equal(buttons.length, 2);
  const disclosure = nodes(stub.get("account-list")).map(node => node.textContent).join(" ");
  assert.match(disclosure, /account currently signed in to this folder/);
  assert.match(disclosure, /may use a changed login before the app detects it/);
  buttons[0].listeners.click[0]();
  await tick();
  assert.deepEqual(calls, [[true, "home-first"]]);
});


test("a newer anonymous folder log stays separate from a current verified check", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-folder-limits-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const windows = usedPercent => [{ name: "5 hour", usedPercent, windowMinutes: 300, resetsAt: new Date(now + 3600000).toISOString() }];
  const synthetic = hash("codex-folder:first");
  ledger.setLimit("codex", { at: new Date(now - 3600000).toISOString(), origin: "log", seat: synthetic, account: "first", isDefault: false, windows: windows(30) });
  ledger.setLimit("codex", { at: new Date(now - 1800000).toISOString(), origin: "codex-check", seat: "fixture-first", account: "first", isDefault: false, windows: windows(40) });
  assert.deepEqual(ledger.limits(new Date(now)).codex.bySeat.map(row => row.seat), [hash("fixture-first")]);
  ledger.setLimit("codex", { at: new Date(now - 600000).toISOString(), origin: "log", seat: synthetic, account: "first", isDefault: false, windows: windows(90) });
  const limits = ledger.limits(new Date(now));
  assert.deepEqual(limits.codex.bySeat.map(row => [row.seat, row.windows[0].usedPercent]), [[hash("fixture-first"), 40]]);
  assert.equal(alertsToSend(limits, [80], {}, [["codex", "Codex"]]).send.length, 0);
  const readings = ledger.plannerRows(new Date(now - 7200000).toISOString(), true).readings;
  assert.deepEqual(readings.filter(row => row.seat === synthetic).map(row => row.usedPercent), [30, 90]);
  assert.deepEqual(readings.filter(row => row.seat === hash("fixture-first")).map(row => row.usedPercent), [40]);
});


test("a bound folder keeps its shared default seat after account refresh", () => {
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const code = between(main, "function codexHomeSeat(", "\n// Claude Code and the Claude desktop app");
  const home = { kind: "codex", isDefault: false, dir: resolve(tmpdir(), "fixture", "first"), label: "first" };
  const seat = hash("fixture-default");
  const homeSeats = new Map();
  const context = { homes: [], homeSeats, createHash, resolve, Date, listHomes: () => [home],
    settings: { extraFolders: [{ source: "codex", path: home.dir, codexCheck: true, codexCheckSeat: seat }] },
    ledger: { seats: () => [{ seat, source: "codex", account: null, updatedAt: new Date().toISOString() }],
      limits: () => ({ codex: { bySeat: [{ seat, origin: "codex-check" }] } }) } };
  vm.runInNewContext(code + "\nreadAccounts()", context);
  assert.equal(homeSeats.get(home.dir).seat, seat);
  context.settings.extraFolders[0].codexCheckBlocked = true;
  vm.runInNewContext("readAccounts()", context);
  assert.equal(homeSeats.has(home.dir), false);
});


test("revocation restores a same-seat log and keeps another authorized shared seat", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-revoke-check-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const windows = usedPercent => [{ name: "5 hour", usedPercent, windowMinutes: 300, resetsAt: new Date(now + 3600000).toISOString() }];
  ledger.setLimit("codex", { at: new Date(now - 20000).toISOString(), origin: "log", seat: "fixture-shared", account: "first", isDefault: false, windows: windows(35) });
  ledger.setLimit("codex", { at: new Date(now - 10000).toISOString(), origin: "codex-check", seat: "fixture-shared", account: "first", isDefault: false, windows: windows(90) });
  ledger.setLimit("codex", { at: new Date(now - 5000).toISOString(), origin: "codex-check", seat: "fixture-shared", account: "second", isDefault: false, windows: windows(90) });
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const code = between(main, "function revokeExtraCodexCheck(", "\nfunction runExtraCodexChecks()");
  const seat = hash("fixture-shared");
  const folder = { id: "first", label: "first", codexCheckSeat: seat, codexCheck: true, source: "codex" };
  const other = { id: "second", label: "second", codexCheckSeat: seat, codexCheck: true, source: "codex" };
  const context = { ledger, Date, homes: [], homeSeats: new Map(), settings: { codexCheck: false, extraFolders: [folder, other] } };
  vm.runInNewContext(code, context);
  context.revokeExtraCodexCheck(folder);
  assert.equal(ledger.limits(new Date()).codex.bySeat[0].windows[0].usedPercent, 90);
  context.settings.extraFolders = [other];
  context.revokeExtraCodexCheck(other);
  const restored = ledger.limits(new Date()).codex.bySeat;
  assert.deepEqual(restored.map(row => [row.origin, row.windows[0].usedPercent]), [["log", 35]]);
  assert.deepEqual(ledger.plannerRows(new Date(now - 3600000).toISOString(), true).readings.map(row => row.usedPercent), [35]);
  assert.deepEqual(alertsToSend(ledger.limits(new Date()), [80], {}, [["codex", "Codex"]]).send, []);
});

test("a log imported after a check cannot rename the default seat", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-import-seat-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const seat = hash("fixture-default");
  const windows = [{ name: "5 hour", usedPercent: 20, windowMinutes: 300, resetsAt: new Date(now + 3600000).toISOString() }];
  ledger.upsertSeat({ seat, source: "codex", account: null, label: "default" });
  ledger.setLimit("codex", { origin: "codex-check", seat, windows });
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const code = between(main, "    onBatch: given => {", "    onProgress: progress =>");
  const context = { ledger, Date, settings: { servers: [] }, homes: [{ kind: "codex", isDefault: true, dir: "/fixture/default" }],
    homeSeats: new Map([["/fixture/default", { seat }]]), remote: { localLimits: value => value }, notify() {}, lastUpdate: null };
  const callback = vm.runInNewContext(`({ ${code} })`, context).onBatch;
  callback({ rows: [], states: {}, limits: { codex: { at: new Date(now + 100).toISOString(), origin: "log", seat,
    account: "first", isDefault: false, windows } } });
  assert.equal(ledger.seats().find(row => row.seat === seat).account, null);
  assert.equal(ledger.limits(new Date(now + 200)).codex.seat, seat);
});

test("an expired check leaves a fresh anonymous folder log unverified", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-expired-alias-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const windows = usedPercent => [{ name: "5 hour", usedPercent, windowMinutes: 300, resetsAt: new Date(now + 3600000).toISOString() }];
  const synthetic = hash("codex-folder:first");
  ledger.setLimit("codex", { at: new Date(now - 6 * 3600000).toISOString(), origin: "codex-check", seat: "fixture-first", account: "first", isDefault: false, windows: windows(40) });
  ledger.setLimit("codex", { at: new Date(now - 60000).toISOString(), origin: "log", seat: synthetic, account: "first", isDefault: false, windows: windows(60) });
  const limits = ledger.limits(new Date(now));
  assert.deepEqual(limits.codex.bySeat.map(row => [row.seat, row.windows[0].usedPercent, row.unverified]), [[synthetic, 60, true]]);
  assert.deepEqual([...new Set(ledger.plannerRows(new Date(now - 8 * 3600000).toISOString(), true).readings.map(row => row.seat))].sort(), [hash("fixture-first"), synthetic].sort());
  assert.deepEqual(alertsToSend(ledger.limits(new Date(now)), [50], {}, [["codex", "Codex"]]).send, []);
});

test("revocation keeps a newer same-seat log without check credits or history", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-revoke-log-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const windows = usedPercent => [{ name: "5 hour", usedPercent, windowMinutes: 300, resetsAt: new Date(now + 3600000).toISOString() }];
  const seat = "fixture-first";
  ledger.setLimit("codex", { at: new Date(now - 120000).toISOString(), origin: "codex-check", seat, account: "first", isDefault: false, windows: windows(90), resetCredits: { count: 1 } });
  ledger.setLimit("codex", { at: new Date(now - 60000).toISOString(), origin: "log", seat, account: "first", isDefault: false, windows: windows(40) });
  ledger.revokeCodexCheck(seat);
  assert.deepEqual(ledger.limits(new Date(now)).codex.bySeat.map(row => [row.origin, row.windows[0].usedPercent]), [["log", 40]]);
  assert.deepEqual(ledger.plannerRows(new Date(now - 3600000).toISOString(), true).readings.map(row => row.usedPercent), [40]);
  assert.deepEqual(alertsToSend(ledger.limits(new Date(now)), [80], {}, [["codex", "Codex"]]).send, []);
});


test("two authorized folders sharing one seat suppress anonymous readings without relabeling history", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-shared-folders-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const windows = usedPercent => [{ name: "5 hour", usedPercent, windowMinutes: 300, resetsAt: new Date(now + 3600000).toISOString() }];
  const at = offset => new Date(now + offset).toISOString();
  const a = hash("codex-folder:first"), b = hash("codex-folder:second"), verified = hash("fixture-shared");
  ledger.setLimit("codex", { at: at(-40000), origin: "codex-check", seat: "fixture-shared", account: "first", isDefault: false, windows: windows(20) });
  ledger.setLimit("codex", { at: at(-30000), origin: "log", seat: a, account: "first", isDefault: false, windows: windows(90) });
  ledger.setLimit("codex", { at: at(-20000), origin: "codex-check", seat: "fixture-shared", account: "second", isDefault: false, windows: windows(30) });
  ledger.setLimit("codex", { at: at(-10000), origin: "log", seat: b, account: "second", isDefault: false, windows: windows(95) });
  const limits = ledger.limits(new Date(now));
  assert.deepEqual(limits.codex.bySeat.map(row => [row.seat, row.windows[0].usedPercent]), [[verified, 30]]);
  assert.deepEqual(alertsToSend(limits, [80], {}, [["codex", "Codex"]]).send, []);
  const readings = ledger.plannerRows(at(-3600000), true).readings;
  assert.deepEqual(readings.filter(row => row.seat === a).map(row => row.usedPercent), [90]);
  assert.deepEqual(readings.filter(row => row.seat === b).map(row => row.usedPercent), [95]);
  assert.deepEqual(readings.filter(row => row.seat === verified).map(row => row.usedPercent), [20, 30]);
  ledger.rebindCodexCheck(verified, "first", "second");
  const after = ledger.limits(new Date(now));
  assert.deepEqual(after.codex.bySeat.map(row => row.seat).sort(), [a, verified].sort());
  assert.deepEqual(alertsToSend(ledger.limits(new Date(now)), [80], {}, [["codex", "Codex"]]).send, []);
});

test("an anonymous folder reading names the folder and says the account is unknown", () => {
  const { page, APP } = require("./page.cjs");
  const stub = page();
  vm.runInNewContext(APP + `\n;globalThis.drawLimits = value => { state = { limitSources: LIMIT_SOURCES, ...value }; renderWindowUse = () => {}; renderSwitch = () => {}; renderLimits(); };`, Object.assign(stub.window, { LIMIT_SOURCES }));
  const seat = hash("codex-folder:first");
  stub.window.drawLimits({ accounts: [{ kind: "codex", label: "first", isDefault: false, seats: [{ seat, folderOnly: true }] }],
    limits: { codex: { kind: "none", windows: [], bySeat: [{ seat, origin: "log", unverified: true, windows: [] }] } } });
  const textOf = node => [node.textContent, ...node.children.flatMap(child => typeof child === "string" ? [child] : textOf(child))];
  assert.match(textOf(stub.get("limit-list")).join(" "), /first.*folder log, account unknown/);
});


test("a shared seat does not borrow freshness from another folder", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-shared-freshness-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const at = ms => new Date(now + ms).toISOString();
  const windows = usedPercent => [{ name: "5 hour", usedPercent, windowMinutes: 300, resetsAt: at(3600000) }];
  const unknownA = hash("codex-folder:first"), unknownB = hash("codex-folder:second"), seat = hash("fixture-shared");
  ledger.setLimit("codex", { at: at(-6 * 3600000), origin: "codex-check", seat: "fixture-shared", account: "first", isDefault: false, windows: windows(20) });
  ledger.setLimit("codex", { at: at(-180000), origin: "codex-check", seat: "fixture-shared", account: "second", isDefault: false, windows: windows(30) });
  ledger.setLimit("codex", { at: at(-120000), origin: "log", seat: unknownA, account: "first", isDefault: false, windows: windows(90) });
  ledger.setLimit("codex", { at: at(-60000), origin: "log", seat: unknownB, account: "second", isDefault: false, windows: windows(95) });
  const limits = ledger.limits(new Date(now));
  assert.deepEqual(limits.codex.bySeat.map(row => row.seat).sort(), [seat, unknownA].sort());
  assert.equal(limits.codex.bySeat.find(row => row.seat === unknownA).unverified, true);
  assert.deepEqual(alertsToSend(ledger.limits(new Date(now)), [80], {}, [["codex", "Codex"]]).send, []);
});

test("a same-seat log does not erase a still-current folder check", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-verified-snapshot-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const at = ms => new Date(now + ms).toISOString();
  const windows = usedPercent => [{ name: "5 hour", usedPercent, windowMinutes: 300, resetsAt: at(3600000) }];
  const seat = hash("fixture-first"), unknown = hash("codex-folder:first");
  ledger.setLimit("codex", { at: at(-180000), origin: "codex-check", seat: "fixture-first", account: "first", isDefault: false, windows: windows(20) });
  ledger.setLimit("codex", { at: at(-120000), origin: "log", seat: "fixture-first", account: "first", isDefault: false, windows: windows(30) });
  ledger.setLimit("codex", { at: at(-60000), origin: "log", seat: unknown, account: "first", isDefault: false, windows: windows(95) });
  assert.deepEqual(ledger.limits(new Date(now)).codex.bySeat.map(row => [row.seat, row.windows[0].usedPercent]), [[seat, 30]]);
  ledger.revokeCodexCheck(seat);
  assert.deepEqual(ledger.limits(new Date(now)).codex.bySeat.map(row => row.seat).sort(), [seat, unknown].sort());
});


test("out-of-order shared-seat checks retain each folder's own binding", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-out-of-order-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const at = ms => new Date(now + ms).toISOString();
  const windows = usedPercent => [{ name: "5 hour", usedPercent, windowMinutes: 300, resetsAt: at(3600000) }];
  const a = hash("codex-folder:first"), b = hash("codex-folder:second"), seat = hash("fixture-shared");
  ledger.setLimit("codex", { at: at(-10000), origin: "codex-check", seat: "fixture-shared", account: "second", isDefault: false, windows: windows(30) });
  ledger.setLimit("codex", { at: at(-20000), origin: "codex-check", seat: "fixture-shared", account: "first", isDefault: false, windows: windows(20) });
  ledger.setLimit("codex", { at: at(-5000), origin: "log", seat: a, account: "first", isDefault: false, windows: windows(90) });
  ledger.setLimit("codex", { at: at(-4000), origin: "log", seat: b, account: "second", isDefault: false, windows: windows(95) });
  const limits = ledger.limits(new Date(now));
  assert.deepEqual(limits.codex.bySeat.map(row => [row.seat, row.windows[0].usedPercent]), [[seat, 30]]);
  assert.deepEqual(alertsToSend(limits, [80], {}, [["codex", "Codex"]]).send, []);
});

test("account and planner views keep anonymous seats tied to their folder", () => {
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const code = between(main, "function plannerSeats(", "\n\nfunction staleLimitView(");
  const real = hash("fixture-first"), unknown = hash("codex-folder:first");
  const home = { id: "home-first", kind: "codex", label: "first", dir: resolve(tmpdir(), "fixture", "first"), isDefault: false, added: true, found: true };
  const context = { createHash, resolve, homes: [home], homeSeats: new Map([[home.dir, { seat: real }]]),
    settings: { extraFolders: [{ id: "id-first", source: "codex", path: home.dir, codexCheck: true }] }, extraCodexStatus: new Map(),
    ledger: { seats: () => [{ seat: unknown, source: "codex", account: "first" }, { seat: real, source: "codex", account: "first" }] } };
  vm.runInNewContext(code, context);
  const view = context.accountsView()[0];
  assert.deepEqual(Array.from(view.seats, seat => [seat.seat, !!seat.folderOnly]), [[real, false], [unknown, true]]);
  const planned = context.plannerSeats({ codex: { kind: "none", bySeat: [{ seat: unknown, unverified: true }] } });
  assert.equal(planned.codex[1].account, "first");
  assert.equal(planned.codex[1].seat, unknown);
});

test("verified planning and snapshot status exclude calls without a matching seat", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-verified-calls-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const id = "fixture-first", seat = hash(id);
  ledger.upsertSeat({ seat: id, source: "codex", account: "first" });
  ledger.setLimit("codex", { at: new Date(now - 2 * 3600000).toISOString(), origin: "codex-check", seat: id, account: "first", isDefault: false,
    windows: [{ name: "5 hour", usedPercent: 30, windowMinutes: 300, resetsAt: new Date(now + 3600000).toISOString() }] });
  const call = (extId, callSeat) => ({ source: "codex", extId, at: new Date(now - 3600000).toISOString(), provider: "fixture",
    model: "fixture", client: "fixture", endpoint: "codex", status: 200, input: 10, cached: 0, output: 1, account: "first", seat: callSeat });
  ledger.insert([call("unknown-call", null)]);
  assert.equal(ledger.limits(new Date(now)).codex.bySeat[0].usedSince, false);
  ledger.insert([call("verified-call", id), { ...call("verified-other-folder", id), account: "second" }]);
  assert.equal(ledger.limits(new Date(now)).codex.bySeat[0].usedSince, true);
  const data = ledger.plannerRows(new Date(now - 3 * 3600000).toISOString(), true);
  const planner = readFileSync(join(__dirname, "..", "desktop", "planner.cjs"), "utf8").replace(/\r\n/g, "\n");
  const code = between(planner, "function seatRows(", "\nconst DEFAULT_SEAT");
  const seatRows = vm.runInNewContext(code + "\nseatRows", {});
  const rows = seatRows(data, "codex", "codex", { seat, account: "first", isDefault: false, verified: true });
  assert.equal(rows.calls.length, 2);
  assert.deepEqual(Array.from(rows.calls, row => row.seat), [seat, seat]);
});

test("verified default seat includes only its seatless default calls", () => {
  const planner = readFileSync(join(__dirname, "..", "desktop", "planner.cjs"), "utf8").replace(/\r\n/g, "\n");
  const seatRows = vm.runInNewContext(between(planner, "function seatRows(", "\nconst DEFAULT_SEAT") + "\nseatRows", {});
  const calls = [
    { source: "codex", seat: "own", account: null },
    { source: "codex", seat: null, account: null },
    { source: "codex", seat: null, account: "other" },
    { source: "codex", seat: "other", account: null },
  ];
  const select = isDefault => seatRows({ calls, readings: [] }, "codex", "codex", { seat: "own", isDefault, verified: true }).calls;
  assert.deepEqual(Array.from(select(true), row => calls.indexOf(row)), [0, 1]);
  assert.deepEqual(Array.from(select(false), row => calls.indexOf(row)), [0]);
});

test("revoking or blocking the latest shared check restores the other authorized value", t => {
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const runner = between(main, "function blockExtraCodexFolder(", "\n// A symlinked folder");
  for (const blocked of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), "harbor-shared-revocation-"));
    const ledger = openLedger(join(dir, "ledger.sqlite"));
    t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
    const now = Date.now(), seat = hash("fixture-shared");
    const windows = usedPercent => [{ name: "5 hour", usedPercent, windowMinutes: 300, resetsAt: new Date(now + 3600000).toISOString() }];
    const first = { id: "first", source: "codex", label: "first", path: join(dir, "first"), codexCheck: true, codexCheckSeat: seat };
    const second = { id: "second", source: "codex", label: "second", path: join(dir, "second"), codexCheck: true, codexCheckSeat: seat };
    ledger.setLimit("codex", { at: new Date(now - 120000).toISOString(), origin: "codex-check", seat: "fixture-shared", account: "second", isDefault: false, plan: "second-plan", windows: windows(20) });
    ledger.setLimit("codex", { at: new Date(now - 60000).toISOString(), origin: "codex-check", seat: "fixture-shared", account: "first", isDefault: false, plan: "first-plan", windows: windows(90) });
    assert.equal(ledger.limits(new Date(now)).codex.bySeat[0].windows[0].usedPercent, 90);
    const context = { ledger, Date, resolve, homes: [], homeSeats: new Map(), settings: { codexCheck: false, extraFolders: [first, second] },
      extraCodexRuns: new Map(), extraCodexStatus: new Map(), notify() {} };
    context.saveSettings = change => { context.settings = { ...context.settings, ...change }; };
    vm.runInNewContext(runner, context);
    if (blocked) context.blockExtraCodexFolder(first, "codex-account-changed");
    else context.revokeExtraCodexCheck(first);
    const limit = ledger.limits(new Date(now)).codex.bySeat[0];
    assert.equal(limit.windows[0].usedPercent, 20);
    assert.deepEqual(alertsToSend(ledger.limits(new Date(now)), [80], {}, [["codex", "Codex"]]).send, []);
    assert.deepEqual(ledger.plannerRows(new Date(now - 3600000).toISOString(), true).readings.map(row => row.usedPercent), [20]);
  }
});

test("an expired latest check does not hide a shared live weekly check", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-shared-windows-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now(), seat = hash("fixture-shared"), anonymous = hash("codex-folder:second");
  ledger.setLimit("codex", { at: new Date(now - 3 * 3600000).toISOString(), origin: "codex-check", seat: "fixture-shared", account: "second", isDefault: false,
    windows: [{ name: "weekly", usedPercent: 20, windowMinutes: 10080, resetsAt: new Date(now + 86400000).toISOString() }] });
  ledger.setLimit("codex", { at: new Date(now - 2 * 3600000).toISOString(), origin: "codex-check", seat: "fixture-shared", account: "first", isDefault: false,
    windows: [{ name: "5 hour", usedPercent: 90, windowMinutes: 300, resetsAt: new Date(now - 3600000).toISOString() }] });
  ledger.setLimit("codex", { at: new Date(now - 60000).toISOString(), origin: "log", seat: anonymous, account: "second", isDefault: false,
    windows: [{ name: "weekly", usedPercent: 95, windowMinutes: 10080, resetsAt: new Date(now + 86400000).toISOString() }] });
  const limits = ledger.limits(new Date(now));
  assert.deepEqual(limits.codex.bySeat.map(row => [row.seat, row.windows[0].name, row.windows[0].usedPercent]), [[seat, "weekly", 20]]);
  assert.deepEqual(alertsToSend(ledger.limits(new Date(now)), [80], {}, [["codex", "Codex"]]).send, []);
});

test("revoking an extra check restores a separately authorized default check", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-default-restore-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now(), seat = hash("fixture-shared");
  const windows = usedPercent => [{ name: "5 hour", usedPercent, windowMinutes: 300, resetsAt: new Date(now + 3600000).toISOString() }];
  ledger.setLimit("codex", { at: new Date(now - 120000).toISOString(), origin: "codex-check", seat: "fixture-shared", windows: windows(20) });
  ledger.setLimit("codex", { at: new Date(now - 60000).toISOString(), origin: "codex-check", seat: "fixture-shared", account: "first", isDefault: false, windows: windows(90) });
  assert.equal(ledger.rebindCodexCheck(seat, "first", null, true), true);
  assert.equal(ledger.limits(new Date(now)).codex.bySeat[0].windows[0].usedPercent, 20);
  assert.deepEqual(alertsToSend(ledger.limits(new Date(now)), [80], {}, [["codex", "Codex"]]).send, []);
});


test("account seat lookup handles Windows-style absolute folder paths", () => {
  const { win32 } = require("node:path");
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const code = between(main, "function codexHomeSeat(", "\n// Claude Code and the Claude desktop app");
  const dir = win32.resolve("C:/fixture/first"), seat = hash("fixture-default");
  const home = { kind: "codex", isDefault: false, dir, label: "first" };
  const homeSeats = new Map();
  const context = { homes: [], homeSeats, createHash, resolve: win32.resolve, Date, listHomes: () => [home],
    settings: { extraFolders: [{ source: "codex", path: "C:/fixture/first", codexCheck: true, codexCheckSeat: seat }] },
    ledger: { seats: () => [{ seat, source: "codex", account: null, updatedAt: new Date().toISOString() }],
      limits: () => ({ codex: { bySeat: [{ seat, origin: "codex-check" }] } }) } };
  vm.runInNewContext(code + "\nreadAccounts()", context);
  assert.equal(homeSeats.get(dir).seat, seat);
});
