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

const hash = id => createHash("sha256").update(id).digest("hex").slice(0, 16);
const tick = () => new Promise(done => setImmediate(done));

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
  const handlers = {};
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8");
  const runner = main.slice(main.indexOf("function codexFolderIdentity("), main.indexOf("\n// A symlinked folder"));
  const handler = main.slice(main.indexOf('  handler("set-codex-folder-check"'), main.indexOf('  handler("add-folder"'));
  const remove = main.slice(main.indexOf('  handler("remove-folder"'), main.indexOf('  // The host is checked'));
  const context = { ledger, createHash, join, resolve, statSync, realpathSync, AbortController, AbortSignal, Date, Map, homes,
    settings: { extraFolders: folders }, extraCodexRuns: new Map(), extraCodexStatus: new Map(), quitting: new AbortController(),
    homeSeats: new Map([[homes[0].dir, { seat: hash("fixture-default") }]]),
    codexPath: () => "/fixture/codex", checkCodex: input => new Promise(done => pending.push({ input, done })),
    CODEX_CHECK_EVERY: 900000, notify() {}, checkAlerts() {}, readAccounts() {}, handler: (name, fn) => { handlers[name] = fn; } };
  Object.assign(context, { directory: dir, readFileSync, writeFileSync, renameSync,
    DEFAULTS: { sources: {}, extraFolders: [] }, remote: {} });
  const settingsCode = main.slice(main.indexOf("function readSettings()"), main.indexOf("\nfunction applyLoginItem()"));
  vm.runInNewContext(settingsCode + "\n" + runner + "\n" + handler + "\n" + remove, context);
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
  context.runExtraCodexCheck(context.settings.extraFolders[0]);
  pending[3].done(answer("fixture-other", 99));
  await tick();
  assert.equal(context.extraCodexStatus.get("id-first").error, "codex-account-changed");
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
  set(true, "home-first");
  pending[4].done(answer("fixture-default", 45));
  await tick();
  assert.equal(ledger.limits(new Date()).codex.seat, hash("fixture-default"));
  assert.equal(ledger.seats().find(row => row.seat === hash("fixture-default")).account, null);
  set(false, "home-second");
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
  set(true, "home-first");
  assert.equal(pending.length, 7);
  const moved = folders[0].path + "-old";
  renameSync(folders[0].path, moved);
  mkdirSync(folders[0].path);
  pending[6].done(answer("fixture-replaced", 99));
  await tick();
  assert.ok(!ledger.seats().some(row => row.seat === hash("fixture-replaced")));
  assert.equal(context.extraCodexStatus.get("id-first").error, "codex-home-changed");
  context.extraCodexStatus.delete("id-first");
  context.runExtraCodexChecks();
  assert.equal(pending.length, 7);
  assert.equal(context.extraCodexStatus.get("id-first").error, "codex-home-changed");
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


test("a newer anonymous folder log replaces the check for the same folder", t => {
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
  assert.deepEqual(limits.codex.bySeat.map(row => [row.seat, row.windows[0].usedPercent]), [[hash("fixture-first"), 90]]);
  assert.equal(alertsToSend(limits, [80], {}, [["codex", "Codex"]]).send.length, 1);
  assert.deepEqual([...new Set(ledger.plannerRows(new Date(now - 7200000).toISOString(), true).readings.map(row => row.seat))], [hash("fixture-first")]);
});


test("a bound folder keeps its shared default seat after account refresh", () => {
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8");
  const code = main.slice(main.indexOf("function readAccounts()"), main.indexOf("\n// Claude Code and the Claude desktop app"));
  const home = { kind: "codex", isDefault: false, dir: "/fixture/first", label: "first" };
  const seat = hash("fixture-default");
  const homeSeats = new Map();
  const context = { homes: [], homeSeats, resolve, Date, listHomes: () => [home],
    settings: { extraFolders: [{ source: "codex", path: home.dir, codexCheck: true, codexCheckSeat: seat }] },
    ledger: { seats: () => [{ seat, source: "codex", account: null, updatedAt: new Date().toISOString() }],
      limits: () => ({ codex: { bySeat: [{ seat, origin: "codex-check" }] } }) } };
  vm.runInNewContext(code + "\nreadAccounts()", context);
  assert.equal(homeSeats.get(home.dir).seat, seat);
});


test("revocation restores a same-seat log and keeps another authorized shared seat", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-revoke-check-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const windows = usedPercent => [{ name: "5 hour", usedPercent, windowMinutes: 300, resetsAt: new Date(now + 3600000).toISOString() }];
  ledger.setLimit("codex", { at: new Date(now - 20000).toISOString(), origin: "log", seat: "fixture-shared", account: "first", isDefault: false, windows: windows(35) });
  ledger.setLimit("codex", { at: new Date(now - 10000).toISOString(), origin: "codex-check", seat: "fixture-shared", account: "first", isDefault: false, windows: windows(90) });
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8");
  const code = main.slice(main.indexOf("function revokeExtraCodexCheck("), main.indexOf("\nfunction runExtraCodexChecks()"));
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
  const main = readFileSync(join(__dirname, "..", "desktop", "main.cjs"), "utf8");
  const code = main.slice(main.indexOf("    onBatch: given => {"), main.indexOf("    onProgress: progress =>"));
  const context = { ledger, Date, settings: { servers: [] }, homes: [{ kind: "codex", isDefault: true, dir: "/fixture/default" }],
    homeSeats: new Map([["/fixture/default", { seat }]]), remote: { localLimits: value => value }, notify() {}, lastUpdate: null };
  const callback = vm.runInNewContext(`({ ${code} })`, context).onBatch;
  callback({ rows: [], states: {}, limits: { codex: { at: new Date(now + 100).toISOString(), origin: "log", seat,
    account: "first", isDefault: false, windows } } });
  assert.equal(ledger.seats().find(row => row.seat === seat).account, null);
  assert.equal(ledger.limits(new Date(now + 200)).codex.seat, seat);
});

test("an expired check still groups a fresh anonymous folder log", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-expired-alias-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const windows = usedPercent => [{ name: "5 hour", usedPercent, windowMinutes: 300, resetsAt: new Date(now + 3600000).toISOString() }];
  const synthetic = hash("codex-folder:first");
  ledger.setLimit("codex", { at: new Date(now - 6 * 3600000).toISOString(), origin: "codex-check", seat: "fixture-first", account: "first", isDefault: false, windows: windows(40) });
  ledger.setLimit("codex", { at: new Date(now - 60000).toISOString(), origin: "log", seat: synthetic, account: "first", isDefault: false, windows: windows(60) });
  assert.deepEqual(ledger.limits(new Date(now)).codex.bySeat.map(row => [row.seat, row.windows[0].usedPercent]), [[hash("fixture-first"), 60]]);
  assert.deepEqual([...new Set(ledger.plannerRows(new Date(now - 8 * 3600000).toISOString(), true).readings.map(row => row.seat))], [hash("fixture-first")]);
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
