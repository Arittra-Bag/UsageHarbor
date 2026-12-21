"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const net = require("node:net");
const { createHash } = require("node:crypto");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { tmpdir } = require("node:os");
const { pathToFileURL } = require("node:url");
const { DatabaseSync } = require("node:sqlite");
const { openLedger } = require("../desktop/ledger.cjs");
const { alertsToSend } = require("../desktop/alerts.cjs");
const statusline = require("../desktop/statusline.cjs");

const HOUR = 3600000;
const SESSION = "0b9f6c1e-5d2a-4c3b-9e8f-1a2b3c4d5e6f";
const GEMINI_CHAT = `session-2026-11-30T10-00-${SESSION.slice(0, 8)}.jsonl`;
const iso = ms => new Date(ms).toISOString();
const hash = id => createHash("sha256").update(id).digest("hex").slice(0, 16);
const LABELS = [["claude", "Claude"], ["codex", "Codex"], ["copilot", "Copilot"]];

function put(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
}

// Puts the stubs in the module cache for main.cjs, and after the test takes them and main out again, puts the
// environment back and deletes the temp root. Gives main.cjs's path.
function installStubs(t, stubs, { events, savedEnv, root }) {
  const main = require.resolve("../desktop/main.cjs");
  for (const [id, exports] of stubs) {
    const stub = new Module(id);
    Object.assign(stub, { filename: id, loaded: true, exports });
    require.cache[id] = stub;
  }
  t.after(() => {
    events.get("will-quit")?.();
    for (const id of [main, ...stubs.map(([id]) => id)]) delete require.cache[id];
    for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
    Object.assign(process.env, savedEnv);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return main;
}

function ledgerIn(t) {
  const folder = mkdtempSync(join(tmpdir(), "harbor-seats-"));
  const ledger = openLedger(join(folder, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(folder, { recursive: true, force: true }); });
  return ledger;
}

test("two seats of one tool keep their own reading and the default account keeps the 1.x shape", t => {
  const ledger = ledgerIn(t);
  const now = Date.parse("2026-12-01T12:00:00.000Z");
  const window = usedPercent => [{ name: "5 hour", usedPercent, resetsAt: iso(now + HOUR), windowMinutes: 300 }];
  ledger.setLimit("claude", { at: iso(now), seat: "org-home", windows: window(40) });
  ledger.setLimit("claude", { at: iso(now + 1000), origin: "claude-cache", seat: "org-work", isDefault: false, windows: window(90) });
  let { claude } = ledger.limits(new Date(now + 2000));
  // The work seat is fresher, but it is not the default account, so the top level still shows the home seat.
  assert.deepEqual([claude.kind, claude.seat, claude.usedPercent], ["actual", hash("org-home"), 40]);
  assert.deepEqual(claude.bySeat.map(({ windows, ...rest }) => ({ ...rest, used: windows[0].usedPercent })).sort((a, b) => a.used - b.used), [
    { seat: hash("org-home"), origin: "statusline", observedAt: iso(now), kind: "actual", usedSince: false, used: 40 },
    { seat: hash("org-work"), origin: "claude-cache", observedAt: iso(now + 1000), kind: "actual", usedSince: false, used: 90 }]);
  assert.deepEqual(Object.keys(claude.bySeat[0]).sort(), ["kind", "observedAt", "origin", "seat", "usedSince", "windows"]);
  assert.deepEqual(ledger.report({ now: new Date(now + 2000), days: 1, timeZone: "UTC" }).limits.claude, claude);
  // An older reading never replaces a fresher one for its seat, and never touches the other seat.
  ledger.setLimit("claude", { at: iso(now - 5000), seat: "org-work", isDefault: false, windows: window(10) });
  ledger.setLimit("claude", { at: iso(now + 3000), seat: "org-home", windows: window(45) });
  claude = ledger.limits(new Date(now + 4000)).claude;
  assert.deepEqual(claude.bySeat.map(seat => seat.windows[0].usedPercent).sort(), [45, 90]);
  // The history chart and the planner follow the default account only.
  const history = ledger.report({ now: new Date(now + 4000), days: 1, timeZone: "UTC" }).limitHistory.claude;
  assert.deepEqual(history.map(point => point.usedPercent), [45]);
  assert.deepEqual(ledger.plannerRows(iso(now - HOUR)).readings.map(reading => reading.usedPercent), [40, 45]);
  // Suggestions read every seat, with the default account's readings marked mine.
  assert.deepEqual(ledger.plannerRows(iso(now - HOUR), true).readings.map(reading => [reading.seat, reading.usedPercent, reading.mine]),
    [[hash("org-home"), 40, 1], [hash("org-work"), 90, 0], [hash("org-home"), 45, 1]]);
  assert.deepEqual([ledger.limitAt("claude"), ledger.limitAt("claude", "statusline"), ledger.limitAt("claude", "codex-check")],
    [iso(now + 3000), iso(now + 3000), null]);
  // Every write counts, so Suggestions can tell the ledger has not changed without reading it again.
  const changes = ledger.changes();
  assert.equal(ledger.changes(), changes);
  ledger.setLimit("claude", { at: iso(now + 3500), seat: "org-home", windows: window(46) });
  assert.ok(ledger.changes() > changes);
});

test("a reading with reset times beats a fresher one without, and other seats alone leave the default part empty", t => {
  const ledger = ledgerIn(t);
  const now = Date.parse("2026-12-01T12:00:00.000Z");
  ledger.setLimit("claude", { at: iso(now), origin: "claude-cache", seat: "org-home",
    windows: [{ name: "weekly", usedPercent: 30, resetsAt: iso(now + 48 * HOUR), windowMinutes: 10080 }] });
  ledger.setLimit("claude", { at: iso(now + 60000), origin: "claude-app", windows: [{ name: "weekly", usedPercent: 33, resetsAt: null, windowMinutes: 10080 }] });
  const { claude } = ledger.limits(new Date(now + 120000));
  // Both readings are the default account's, so only the winner is listed.
  assert.deepEqual([claude.origin, claude.usedPercent, claude.bySeat.map(seat => seat.origin)], ["claude-cache", 30, ["claude-cache"]]);
  // The live Codex check sends a windows list, where rollout logs send primary and secondary.
  ledger.setLimit("codex", { at: iso(now), origin: "codex-check", seat: "acct-work", isDefault: false, plan: "pro",
    windows: [{ name: "weekly", usedPercent: 70, resetsAt: iso(now + 48 * HOUR), windowMinutes: 10080 }] });
  const { codex, copilot } = ledger.limits(new Date(now));
  assert.deepEqual([codex.kind, codex.usedPercent, codex.windows, codex.bySeat.map(seat => [seat.seat, seat.windows[0].usedPercent])],
    ["none", null, [], [[hash("acct-work"), 70]]]);
  assert.equal(copilot, null);
});

// Liveness is judged by the real clock, so these times follow it.
test("a desktop app sample keeps its seat's live reading with reset times, and takes the seat once that reading has ended", t => {
  const ledger = ledgerIn(t);
  const now = Date.now();
  const weekly = (usedPercent, resetsAt) => [{ name: "weekly", usedPercent, resetsAt, windowMinutes: 10080 }];
  const seat = id => ledger.limits().claude.bySeat.filter(found => found.seat === hash(id))
    .map(found => [found.origin, found.windows[0].usedPercent, found.windows[0].resetsAt]);
  for (const [id, resetsAt] of [["org-work", iso(now + 48 * HOUR)], ["org-ended", iso(now - 1000)]]) {
    ledger.setLimit("claude", { at: iso(now - 60000), origin: "claude-cache", seat: id, isDefault: false, windows: weekly(30, resetsAt) });
    ledger.setLimit("claude", { at: iso(now - 1000), origin: "claude-app", seat: id, isDefault: false, windows: weekly(33, null) });
  }
  assert.deepEqual(seat("org-work"), [["claude-cache", 30, iso(now + 48 * HOUR)]]);
  assert.deepEqual(seat("org-ended"), [["claude-app", 33, null]]);
});

test("readings in the shape the Codex check and the Claude cache return are stored under the time they were seen", t => {
  const ledger = ledgerIn(t);
  const now = Date.parse("2026-12-01T12:00:00.000Z");
  const windows = usedPercent => [{ name: "5 hour", usedPercent, resetsAt: iso(now + HOUR), windowMinutes: 300 },
    { name: "weekly", usedPercent: 10, resetsAt: iso(now + 48 * HOUR), windowMinutes: 10080 }];
  ledger.setLimit("claude", { at: iso(now - 60000), seat: "org-home", windows: windows(50) });
  // A snapshot cached three hours ago is read now. It must not replace the statusline reading of a minute ago.
  ledger.setLimit("claude", { origin: "claude-cache", observedAt: iso(now - 3 * HOUR), seat: "org-home", windows: windows(20) });
  let { claude } = ledger.limits(new Date(now));
  assert.deepEqual([claude.origin, claude.usedPercent, claude.at, claude.bySeat.length], ["statusline", 50, iso(now - 60000), 1]);
  // A snapshot newer than the statusline reading does replace it.
  ledger.setLimit("claude", { origin: "claude-cache", observedAt: iso(now - 1000), seat: "org-home", windows: windows(55) });
  claude = ledger.limits(new Date(now)).claude;
  assert.deepEqual([claude.origin, claude.usedPercent, claude.at, claude.observedAt], ["claude-cache", 55, iso(now - 1000), iso(now - 1000)]);
  // Codex rollout logs send primary and secondary. The live check sends windows, and the newer of the two shows.
  ledger.commitImport({ limits: { codex: { at: iso(now - 60000), plan_type: "plus", primary: { used_percent: 30, window_minutes: 300, resets_at: (now + HOUR) / 1000 } } } });
  ledger.setLimit("codex", { origin: "codex-check", observedAt: iso(now), seat: "acct-1", plan: "pro", windows: windows(35) });
  const { codex } = ledger.limits(new Date(now));
  assert.deepEqual([codex.origin, codex.at, codex.plan, codex.seat, codex.windows.map(window => [window.name, window.usedPercent, window.windowMinutes])],
    ["codex-check", iso(now), "pro", hash("acct-1"), [["5 hour", 35, 300], ["weekly", 10, 10080]]]);
  assert.deepEqual(codex.bySeat.map(seat => [seat.seat, seat.origin]), [[hash("acct-1"), "codex-check"]]);
});

test("forgetting statusline readings drops the seatless ones and one seat's, and keeps every other seat and origin", t => {
  const ledger = ledgerIn(t);
  const now = Date.parse("2026-12-01T12:00:00.000Z");
  const window = usedPercent => [{ name: "5 hour", usedPercent, resetsAt: iso(now + HOUR), windowMinutes: 300 }];
  const cache = { origin: "claude-cache", observedAt: iso(now - 2000), seat: "org-home", windows: window(30) };
  ledger.setLimit("claude", cache);
  ledger.setLimit("claude", { at: iso(now - 1000), seat: "org-home", windows: window(62) });
  ledger.setLimit("claude", { at: iso(now - 500), windows: window(58) });
  ledger.setLimit("claude", { at: iso(now - 1000), seat: "org-work", isDefault: false, windows: window(65) });
  ledger.forgetStatusline("org-home");
  const seats = () => ledger.limits(new Date(now)).claude.bySeat.map(seat => [seat.seat, seat.origin, seat.windows[0].usedPercent]).sort();
  assert.deepEqual(seats(), [[hash("org-work"), "statusline", 65]]);
  // The next cache read puts the default seat back over the history it kept, and the planner sees that history again.
  ledger.setLimit("claude", cache);
  assert.deepEqual(seats(), [[hash("org-home"), "claude-cache", 30], [hash("org-work"), "statusline", 65]].sort());
  assert.deepEqual(ledger.plannerRows(iso(now - HOUR)).readings.map(reading => reading.usedPercent), [30]);
});

test("a ledger from before 2.0 reprices every call once after the upgrade", t => {
  const folder = mkdtempSync(join(tmpdir(), "harbor-reprice-"));
  const file = join(folder, "ledger.sqlite");
  let ledger = openLedger(file);
  // Windows cannot delete an open database, so the last ledger closes before its folder goes.
  t.after(() => { ledger.close(); rmSync(folder, { recursive: true, force: true }); });
  assert.equal(ledger.needsReprice(), false);
  // Stored with no price list, as a model the 1.x list did not know.
  ledger.insert([{ source: "gemini", extId: "a", at: "2026-11-30T12:00:00.000Z", provider: "google", model: "gemini-x", client: "Gemini CLI",
    endpoint: "gemini", status: 200, input: 1_000_000, cached: 0, output: 0 }]);
  ledger.close();
  // Back to the 1.0.5 layout, which had no via column.
  const db = new DatabaseSync(file);
  db.exec("ALTER TABLE calls DROP COLUMN via");
  db.close();
  ledger = openLedger(file);
  assert.equal(ledger.needsReprice(), true);
  const cost = () => ledger.report({ now: new Date("2026-11-30T13:00:00.000Z"), days: 1, timeZone: "UTC" }).totals.cost;
  assert.equal(cost(), 0);
  ledger.setPricer(row => ({ cost: row.input / 1e6, saved: null }));
  ledger.reprice();
  assert.deepEqual([cost(), ledger.needsReprice()], [1, false]);
  ledger.close();
  ledger = openLedger(file);
  assert.equal(ledger.needsReprice(), false);
});

test("alerts are keyed by seat, so two seats of one tool alert on their own", () => {
  const resetsAt = "2026-12-04T15:00:00.000Z";
  const seat = (id, usedPercent) => ({ seat: id, windows: [{ name: "weekly", usedPercent, resetsAt }] });
  const limits = (home, work) => ({ claude: { windows: [], bySeat: [seat(null, home), seat("aaaabbbbccccdddd", work)] } });
  let result = alertsToSend(limits(82, 50), [80, 95], {}, LABELS);
  assert.deepEqual(result.send.map(({ seat, level }) => [seat, level]), [[null, 80]]);
  // The seatless key is the 1.x key, so alerts saved before the upgrade still count.
  assert.deepEqual(Object.keys(result.alerted).sort(), [`claude|aaaabbbbccccdddd|weekly|${Date.parse(resetsAt)}`, `claude|weekly|${Date.parse(resetsAt)}`]);
  result = alertsToSend(limits(85, 96), [80, 95], result.alerted, LABELS);
  assert.deepEqual(result.send.map(({ seat, level }) => [seat, level]), [["aaaabbbbccccdddd", 95]]);
  assert.deepEqual(alertsToSend(limits(85, 96), [80, 95], result.alerted, LABELS).send, []);
});

// main.cjs is loaded once with stand-ins for Electron, the import worker and the Codex check, over a temporary home.
// Nothing here starts a tool or reads a real folder.
test("the main process wiring", async t => {
  const root = mkdtempSync(join(tmpdir(), "harbor-wire-"));
  const home = join(root, "home");
  const profile = join(root, "profile");
  const bin = join(root, "bin");
  const now = Date.now();
  const usage = (five, fetchedAtMs = now - 60000) => ({ fetchedAtMs, utilization: {
    five_hour: { utilization: five, resets_at: iso(now + 2 * HOUR) }, seven_day: { utilization: 20, resets_at: iso(now + 72 * HOUR) } } });
  const login = (id, name, type) => ({ accountUuid: "acct-" + id, emailAddress: `${name.toLowerCase()}@example.com`, organizationUuid: id,
    organizationName: name, organizationType: type, seatTier: "max", organizationRole: "member" });
  put(join(home, ".claude.json"), { oauthAccount: login("org-home", "Personal", "claude_max"), cachedUsageUtilization: usage(85), primaryApiKey: "sk-never-kept" });
  put(join(home, ".claude", "projects", "-work-app", `${SESSION}.jsonl`), JSON.stringify({ type: "user", sessionId: SESSION }) + "\n");
  put(join(home, ".claude-work", ".claude.json"), { oauthAccount: login("org-work", "Acme", "claude_team"), cachedUsageUtilization: usage(96) });
  // The same login in a second folder, read a little later than the default folder.
  put(join(home, ".claude-alt", ".claude.json"), { oauthAccount: login("org-home", "Personal", "claude_max"), cachedUsageUtilization: usage(86, now - 30000) });
  put(join(home, ".codex", "config.toml"), "");
  // Gemini CLI: a chat in the default folder's project, and a second folder that holds .gemini, added by hand by its outer path.
  put(join(home, ".gemini", "tmp", "app", ".project_root"), "/work/app");
  put(join(home, ".gemini", "tmp", "app", "chats", GEMINI_CHAT), JSON.stringify({ sessionId: SESSION, kind: "main" }) + "\n");
  mkdirSync(join(home, ".gemini-work", ".gemini", "tmp"), { recursive: true });
  // Windows only ever runs a plain codex.exe, so the stub carries the name each system looks for.
  const codexName = process.platform === "win32" ? "codex.exe" : "codex";
  put(join(bin, codexName), "");
  const releases = "https://github.com/Arittra-Bag/UsageHarbor/releases/";
  const latestRelease = { version: "99.0.0", url: releases + "tag/v99.0.0", download: releases + "download/v99.0.0/UsageHarbor-99.0.0-macOS-arm64.dmg" };
  put(join(profile, "settings.json"), { onboarded: true, autoPrices: false, checkUpdates: false, latestRelease, adviceLevel: "unknown",
    extraFolders: [{ id: "f1", source: "claude-code", path: join(root, "elsewhere"), label: "side" },
      { id: "f2", source: "gemini", path: join(home, ".gemini-work"), label: "gwork" }] });
  mkdirSync(join(root, "elsewhere"));
  // A Mac swap that could not put the new app in place leaves this file for the next start.
  put(join(profile, "update-failed"), "");
  // A 2.0.1 ledger filed every statusline reading under the default seat, whichever folder's session sent it.
  const seeded = openLedger(join(profile, "usage.sqlite"));
  seeded.setLimit("claude", { at: iso(now - 10000), seat: "org-home", windows: [{ name: "5 hour", usedPercent: 62, resetsAt: iso(now + HOUR), windowMinutes: 300 }] });
  seeded.setLimit("claude", { at: iso(now - 120000), seat: "org-work", isDefault: false, windows: [{ name: "5 hour", usedPercent: 94, resetsAt: iso(now + 2 * HOUR), windowMinutes: 300 }] });
  const bill = { checkedAt: iso(now), end: iso(now), project: null, costs: [{ micros: 1500000 }], usage: { requests: 3, input: 10, output: 5 } };
  seeded.saveReport(bill);
  seeded.close();
  const port = await new Promise(done => {
    const server = net.createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => done(port)); });
  });
  const savedEnv = { ...process.env };
  Object.assign(process.env, { USAGE_HARBOR_HOME: profile, USAGE_HARBOR_SCAN_HOME: home, USAGE_HARBOR_PORT: String(port), PATH: bin });
  for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "GEMINI_CLI_HOME"]) delete process.env[name];

  const handlers = new Map();
  const events = new Map();
  const notices = [];
  const noticeBodies = [];
  const checks = [];
  const options = [];
  const opened = [];
  const paths = {};
  // The folder the Add folder dialog answers with.
  let picked = null;
  let saveResult = { canceled: true };
  let saveOptions;
  const webContents = { send() {}, setWindowOpenHandler() {}, on() {}, session: { setPermissionRequestHandler() {} } };
  const electron = {
    app: { setPath: (name, value) => { paths[name] = value; }, getPath: name => paths[name] ?? root, isPackaged: false,
      requestSingleInstanceLock: () => true, on: (name, fn) => events.set(name, fn), whenReady: () => Promise.resolve(), quit() {},
      getLoginItemSettings: () => ({}), setLoginItemSettings() {}, setAppUserModelId() {}, getLocale: () => "en-US" },
    BrowserWindow: class {
      constructor(given) { options.push(given); this.webContents = webContents; }
      isDestroyed() { return false; } isMinimized() { return false; } once() {} on() {} loadFile() {} show() {} focus() {} setBackgroundColor() {}
    },
    Menu: { setApplicationMenu() {}, buildFromTemplate: items => items },
    Notification: class { static isSupported() { return true; } constructor(given) { this.given = given; } on() {} show() { notices.push(this.given.title); noticeBodies.push(this.given.body); } },
    nativeTheme: { shouldUseDarkColors: false, themeSource: "system", on() {} },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    dialog: { showErrorBox: (...args) => { throw new Error(args.join(" ")); },
      showOpenDialog: async () => ({ canceled: false, filePaths: [picked] }),
      showSaveDialog: async (_window, options) => { saveOptions = options; return saveResult; } },
    shell: { openExternal: async url => { opened.push(url); } },
  };
  const reading = () => ({ origin: "codex-check", observedAt: new Date().toISOString(), planType: "pro", credits: null,
    resetCredits: { count: 2, credits: [{ type: "codexRateLimits", expiresAt: iso(Date.now() + 120 * HOUR) }, { type: "codexRateLimits", expiresAt: null }] },
    windows: [{ name: "weekly", usedPercent: 30, resetsAt: iso(Date.now() + 72 * HOUR), windowMinutes: 10080 }],
    account: { id: "acct-codex-raw", email: "codex@example.com", workspace: "Acme" } });
  const stubs = [[require.resolve("electron"), electron],
    [require.resolve("../desktop/importers/host.cjs"), { runImport: async () => ({ sources: [] }) }],
    [require.resolve("../desktop/codex-check.cjs"), { checkCodex: async given => { checks.push(given); return reading(); } }]];
  const main = installStubs(t, stubs, { events, savedEnv, root });
  const { countsAsChange, readClaudeLimits, readStatusline } = require(main);
  // Everything after the relay starts runs in one turn, so the last handler means the app is up.
  while (!handlers.has("harbor:open-release")) await new Promise(done => setTimeout(done, 10));

  const page = pathToFileURL(join(__dirname, "..", "desktop", "index.html")).href;
  const call = async (name, ...args) => handlers.get("harbor:" + name)({ sender: webContents, senderFrame: { url: page, parent: null } }, ...args);
  const stored = () => readdirSync(profile).filter(name => name.startsWith("usage.sqlite")).map(name => readFileSync(join(profile, name)).toString("latin1")).join("");
  const account = (state, kind, label) => state.accounts.find(found => found.kind === kind && found.label === label);

  await assert.rejects(handlers.get("harbor:state")({ sender: {}, senderFrame: { url: page, parent: null } }), /Invalid desktop caller/);
  assert.equal(options[0].webPreferences.spellcheck, false);

  await t.test("the folder watcher ignores the -shm file every SQLite read touches, so a read never starts another", () => {
    assert.deepEqual(["threads.db", "threads.db-wal", "threads.db-shm", join("sub", "state.vscdb-shm"), "x.jsonl"].map(countsAsChange),
      [true, true, false, false, true]);
  });

  let state = await call("state", 30);
  await t.test("the window gets the last synced OpenAI bill", () => assert.deepEqual(state.official, bill));
  await t.test("accounts list every home with its seat, and offer the ones not added", () => {
    assert.deepEqual(state.accounts.map(({ label, kind, isDefault, added, seats }) => [kind, label, isDefault, added, seats.map(seat => seat.orgName)]), [
      ["claude", "default", true, true, ["Personal"]], ["claude", "alt", false, false, ["Personal"]], ["claude", "work", false, false, ["Acme"]],
      ["codex", "default", true, true, []], ["gemini", "default", true, true, []], ["gemini", "gwork", false, true, []],
      ["claude", "side", false, true, []]]);
    // Only homes found on disk are switch targets. The folder added by hand is not, and main refuses it below. The Gemini
    // CLI folder added by its outer path is the .gemini folder found inside it.
    assert.deepEqual(state.accounts.map(({ label, found }) => [label, found]),
      [["default", true], ["alt", true], ["work", true], ["default", true], ["default", true], ["gwork", true], ["side", false]]);
    assert.equal(account(state, "gemini", "gwork").dir, join(home, ".gemini-work", ".gemini"));
    const work = account(state, "claude", "work");
    assert.equal(work.dir, join(home, ".claude-work"));
    assert.match(work.id, /^[0-9a-f]{16}$/);
    const { updatedAt, ...seat } = work.seats[0];
    assert.deepEqual(seat, { seat: hash("org-work"), source: "claude", account: "work", label: "work", orgName: "Acme", orgType: "claude_team",
      seatTier: "max", role: "member", email: "acme@example.com" });
    assert.ok(state.folderSources.includes("claude-code") && state.folderSources.includes("codex"));
    // The default and alt folders hold one organization and email, so they carry one login. It is a hash, never either value.
    const logins = ["default", "alt", "work"].map(label => account(state, "claude", label).login);
    assert.ok(logins.every(value => /^[0-9a-f]{16}$/.test(value)));
    assert.deepEqual([logins[0] === logins[1], logins[0] === logins[2]], [true, false]);
    assert.equal(account(state, "codex", "default").login, null);
    for (const secret of ["personal@example.com", "acme@example.com"]) assert.ok(!JSON.stringify(state.accounts.map(({ seats, ...home }) => home)).includes(secret), secret);
    // The work folder was only offered: nothing added it to the folders that are read.
    assert.deepEqual(state.settings.extraFolders.map(folder => folder.label), ["side", "gwork"]);
  });

  await t.test("cached Claude usage gives limits per seat with no setup, and each seat alerts", () => {
    const { claude } = state.limits;
    // The alt folder shares the default folder's login. Its fresher reading is the default account's, under its name.
    // The seeded statusline reading was fresher still, so this also shows it went at launch.
    assert.deepEqual([claude.kind, claude.origin, claude.seat, claude.name, claude.usedPercent], ["actual", "claude-cache", hash("org-home"), "5 hour", 86]);
    assert.deepEqual(claude.bySeat.map(seat => [seat.seat, seat.origin, seat.windows[0].usedPercent]).sort(),
      [[hash("org-home"), "claude-cache", 86], [hash("org-work"), "claude-cache", 96]].sort());
    assert.deepEqual([...notices].sort(), ["Claude (work) 5 hour limit at 96%", "Claude 5 hour limit at 86%"]);
    assert.deepEqual(account(state, "claude", "default").seats.map(seat => [seat.account, seat.label]), [[null, "default"]]);
    // Only the usage key and the approved account fields are kept. Raw ids are stored as hashes.
    for (const secret of ["sk-never-kept", "org-home", "org-work", "acct-org-home"]) assert.ok(!stored().includes(secret), secret);
    assert.ok(!JSON.stringify(state).includes("org-home"));
  });

  await t.test("simultaneous forecast and threshold alerts share one notification per seat", async () => {
    assert.equal(notices.length, 2);
    assert.ok(noticeBodies.every(body => body.includes("At this pace it runs out") && body.includes("before it resets")));
    const saved = JSON.parse(readFileSync(join(profile, "settings.json"), "utf8"));
    assert.equal(Object.values(saved.alerted).filter(Boolean).length, 2);
    assert.equal(Object.values(saved.runOutAlerted).filter(Boolean).length, 2);
    assert.equal(state.settings.runOutWarning, "auto");
    await call("set-setting", "runOutWarning", "off");
    assert.equal((await call("state", 30)).settings.runOutWarning, "off");
    await assert.rejects(call("set-setting", "runOutWarning", "no"), /Unknown run-out warning/);
    await call("set-setting", "runOutWarning", "auto");
  });

  await t.test("desktop app samples go to the seat with their org and keep its reset times, and an unknown org's never land", async () => {
    // The desktop app keeps its samples in the system's app data folder.
    const base = { darwin: ["Library", "Application Support"], win32: ["AppData", "Roaming"] }[process.platform] ?? [".config"];
    const file = join(home, ...base, "Claude", "plan-usage-history.json");
    const samples = [];
    // Each read takes only the newest sample, so a newer one is added before every read. All are newer than the cache readings.
    for (const [org, fh] of [["org-work", 50], ["org-stranger", 99], ["org-home", 70], [null, 75]]) {
      samples.push({ t: Date.now() - (4 - samples.length) * 1000, ...(org && { org }), u: { fh, sd: 30 } });
      put(file, { version: 1, samples });
      readClaudeLimits();
    }
    const db = new DatabaseSync(join(profile, "usage.sqlite"), { readOnly: true });
    const rows = db.prepare("SELECT seat, name, used_percent AS usedPercent FROM limit_history WHERE origin = 'claude-app' ORDER BY rowid").all();
    db.close();
    assert.deepEqual(rows.map(row => [row.seat, row.name, row.usedPercent]), [[hash("org-work"), "5 hour", 50], [hash("org-work"), "weekly", 30],
      [hash("org-home"), "5 hour", 70], [hash("org-home"), "weekly", 30], [null, "5 hour", 75], [null, "weekly", 30]]);
    // The samples have no reset times, so every seat keeps its cache reading.
    const { claude } = (await call("state", 30)).limits;
    assert.deepEqual([claude.origin, claude.usedPercent], ["claude-cache", 86]);
    assert.deepEqual(claude.bySeat.map(seat => [seat.seat, seat.origin, seat.windows[0].usedPercent]).sort(),
      [[hash("org-home"), "claude-cache", 86], [hash("org-work"), "claude-cache", 96]].sort());
    for (const secret of ["org-home", "org-work", "org-stranger"]) assert.ok(!stored().includes(secret), secret);
  });

  await t.test("statusline numbers go to the seat of the folder whose session sent them, and an unknown folder's never land", async () => {
    // The seeded reading went once, and the saved setting keeps that from running at the next launch.
    assert.equal(JSON.parse(readFileSync(join(profile, "settings.json"), "utf8")).limitsByFolder, true);
    const resetsAt = Math.floor((now + 2 * HOUR) / 1000);
    const writtenAt = Date.now();
    const saveReading = (name, folder, used, millisecondsAgo) => {
      const file = join(profile, "statusline", name);
      put(file, { session_id: SESSION, transcript_path: join(home, folder, "projects", "-work-app", `${SESSION}.jsonl`),
        rate_limits: { five_hour: { used_percentage: used, resets_at: resetsAt } } });
      // Keep the file times distinct and newer than the desktop samples above.
      const mtime = new Date(writtenAt - millisecondsAgo);
      utimesSync(file, mtime, mtime);
    };
    saveReading("latest.json", ".claude-work", 41, 800);
    readStatusline();
    saveReading("latest.json", ".claude-unknown", 42, 600);
    readStatusline();
    const { claude } = (await call("state", 30)).limits;
    assert.deepEqual(claude.bySeat.map(seat => [seat.seat, seat.origin, seat.windows[0].usedPercent]).sort(),
      [[hash("org-home"), "claude-cache", 86], [hash("org-work"), "statusline", 41]].sort());
    // From 2.1 each folder's command saves under its own id, so two sessions that report between two reads both land.
    saveReading("latest-aaaaaaaaaaaa.json", ".claude-work", 43, 400);
    saveReading("latest-bbbbbbbbbbbb.json", ".claude", 87, 200);
    readStatusline();
    assert.deepEqual((await call("state", 30)).limits.claude.bySeat.map(seat => [seat.seat, seat.origin, seat.windows[0].usedPercent]).sort(),
      [[hash("org-home"), "statusline", 87], [hash("org-work"), "statusline", 43]].sort());
  });

  await t.test("the statusline bridge goes into each Claude folder on its own, and into no other folder", async () => {
    const read = dir => { try { return JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")); } catch { return null; } };
    const [base, alt, work, side] = [".claude", ".claude-alt", ".claude-work"].map(name => join(home, name)).concat(join(root, "elsewhere"));
    // The work folder already has a statusline of its own. A 2.0.1 install already sits in the default folder.
    const own = { type: "command", command: "echo mine", padding: 1 };
    put(join(work, "settings.json"), { statusLine: own, theme: "dark" });
    statusline.install({ claudeDir: base, dataDir: profile });
    let line = (await call("state", 30)).statusline;
    const folder = label => line.folders.find(found => found.label === label);
    assert.deepEqual(line.folders.map(found => [found.label, found.isDefault, found.installed, found.available]),
      [["default", true, true, true], ["alt", false, false, true], ["work", false, false, true], ["side", false, false, true]]);
    assert.deepEqual([line.id, line.installed], [folder("default").id, true]);
    await call("set-statusline", true, folder("work").id);
    await call("set-statusline", true, folder("side").id);
    line = (await call("state", 30)).statusline;
    assert.deepEqual(line.folders.map(found => [found.label, found.installed, found.previous]),
      [["default", true, null], ["alt", false, null], ["work", true, own], ["side", true, null]]);
    // Each install wrote only its own folder, chained to what was there and kept a backup of it.
    assert.equal(read(alt), null);
    assert.deepEqual({ ...read(work), statusLine: { ...read(work).statusLine, command: "x" } }, { statusLine: { ...own, command: "x" }, theme: "dark" });
    assert.notEqual(read(work).statusLine.command, read(side).statusLine.command);
    assert.deepEqual(JSON.parse(readFileSync(join(work, "settings.json.usage-harbor-backup"), "utf8")), { statusLine: own, theme: "dark" });
    // The line the script prints names the default account's limit, so of the folders with the script only the one on
    // that account is given it. A work session prints its own numbers.
    const lineFile = dir => join(profile, "statusline", `line-${read(dir).statusLine.command.split(" ").at(-1)}.txt`);
    assert.match(readFileSync(lineFile(base), "utf8"), /^Today \$0\.00 · Claude 5 hour 87%/);
    assert.deepEqual(readdirSync(join(profile, "statusline")).filter(name => /^line-/.test(name)), [lineFile(base).split(/[\\/]/).at(-1)]);
    // A path, another tool's home, a made-up id and anything that is not an id are refused before a file is touched.
    for (const bad of [undefined, null, 7, base, "/etc", account(state, "codex", "default").id, "0000000000000000", { id: folder("alt").id }]) {
      await assert.rejects(call("set-statusline", true, bad), /Unknown folder/);
    }
    await assert.rejects(call("set-statusline", "yes", folder("alt").id), /Unknown statusline choice/);
    assert.equal(read(alt), null);
    // Undo puts each folder back as it was and leaves the others on.
    await call("set-statusline", false, folder("work").id);
    assert.deepEqual(read(work), { statusLine: own, theme: "dark" });
    // A folder that had no settings.json gets none back.
    await call("set-statusline", false, folder("side").id);
    assert.equal(read(side), null);
    line = (await call("state", 30)).statusline;
    assert.deepEqual(line.folders.map(found => found.installed), [true, false, false, false]);
    await call("set-statusline", false, folder("default").id);
    assert.deepEqual([read(base), (await call("state", 30)).statusline.installed], [null, false]);
  });

  await t.test("a folder already read is refused when added by hand, by its real path", async () => {
    symlinkSync(join(home, ".claude"), join(root, "link"), "junction");
    const before = (await call("state", 30)).settings.extraFolders;
    // The default folder, a link to it, a folder added by hand and the default folder spelled another way.
    for (const dir of [join(home, ".claude"), join(root, "link"), join(root, "elsewhere"), join(home, ".claude", "..", ".claude")]) {
      picked = dir;
      await assert.rejects(call("add-folder", "claude-code", "again"), /That folder is already read/, dir);
    }
    picked = join(home, ".codex");
    await assert.rejects(call("add-folder", "codex", "again"), /That folder is already read/);
    // A Gemini CLI folder is the one that holds .gemini or .gemini itself, so either spelling of one already read is refused.
    for (const dir of [home, join(home, ".gemini"), join(home, ".gemini-work"), join(home, ".gemini-work", ".gemini")]) {
      picked = dir;
      await assert.rejects(call("add-folder", "gemini", "again"), /That folder is already read/, dir);
    }
    assert.deepEqual((await call("state", 30)).settings.extraFolders, before);
  });

  await t.test("a known newer release downloads this system's installer and keeps its notes one click away", async () => {
    // A copy run from source cannot replace itself, so it offers the download and never Update and restart.
    const { update } = await call("state", 7);
    assert.match(update.error, /^The new version could not take the old one's place\. .*Privacy & Security, App Management$/);
    assert.deepEqual(update, { ...latestRelease, restart: false, progress: null, error: update.error });
    assert.ok(!existsSync(join(profile, "update-failed")), "The banner tells it once.");
    await assert.rejects(call("install-update"), /This copy cannot update itself/);
    await call("open-release");
    await call("open-release-notes");
    assert.deepEqual(opened, [latestRelease.download, latestRelease.url]);
  });

  await t.test("Codex check frequency accepts and saves only named choices", async () => {
    assert.equal((await call("state", 30)).settings.codexCheckEvery, "auto");
    for (const choice of ["15min", "hour", "auto"]) {
      await call("set-setting", "codexCheckEvery", choice);
      assert.equal((await call("state", 30)).settings.codexCheckEvery, choice);
      assert.equal(JSON.parse(readFileSync(join(profile, "settings.json"), "utf8")).codexCheckEvery, choice);
    }
    await assert.rejects(call("set-setting", "codexCheckEvery", "5min"), /Unknown Codex check interval/);
  });

  await t.test("the Codex check is off until the setting turns it on", async () => {
    assert.deepEqual(state.codexCheck, { enabled: false, lastAt: null, error: null, autoIntervalMs: null });
    await assert.rejects(call("check-codex-now"), /Turn on the Codex check/);
    await assert.rejects(call("set-setting", "codexCheck", "yes"), /Unknown setting/);
    assert.equal(checks.length, 0);
    await call("set-setting", "codexCheck", true);
    assert.equal(JSON.parse(readFileSync(join(profile, "settings.json"), "utf8")).codexCheck, true);
    const result = await call("check-codex-now");
    assert.equal(result.enabled, true);
    assert.ok(Date.parse(result.throttledUntil) > Date.now());
    await new Promise(done => setImmediate(done));
    // The immediate repeat is throttled; the first binary comes from PATH.
    assert.deepEqual(checks.map(given => given.codexPath), [join(bin, codexName)]);
    state = await call("state", 30);
    assert.deepEqual([state.limits.codex.origin, state.limits.codex.plan, state.limits.codex.usedPercent, state.limits.codex.seat],
      ["codex-check", "pro", 30, hash("acct-codex-raw")]);
    const [seat] = account(state, "codex", "default").seats;
    assert.deepEqual([seat.seat, seat.orgName, seat.seatTier, seat.email], [hash("acct-codex-raw"), "Acme", "pro", "codex@example.com"]);
    assert.equal(state.codexCheck.enabled, true);
    assert.ok(Number.isFinite(state.codexCheck.autoIntervalMs) && state.codexCheck.autoIntervalMs > 0);
    assert.ok(!stored().includes("acct-codex-raw"));
    // The email and workspace are kept in the seats table only, never inside a limit reading.
    const db = new DatabaseSync(join(profile, "usage.sqlite"), { readOnly: true });
    const readings = JSON.stringify([db.prepare("SELECT * FROM limits").all(), db.prepare("SELECT * FROM seat_limits").all(), db.prepare("SELECT * FROM limit_history").all()]);
    db.close();
    assert.ok(readings.includes("codex-check") && !readings.includes("example.com") && !readings.includes("Acme"));
    await call("set-setting", "codexCheck", false);
    await assert.rejects(call("check-codex-now"), /Turn on the Codex check/);
    assert.equal(checks.length, 1);
  });

  await t.test("switchCommand resumes the newest session of the folder being left, by home ids only", async () => {
    const from = account(state, "claude", "default");
    const to = account(state, "claude", "work");
    const alt = account(state, "claude", "alt");
    const input = { tool: "claude", fromId: from.id, toId: to.id };
    // A newer session in the target folder belongs to it, so the default folder's own session is the one resumed.
    put(join(to.dir, "projects", "-work-app", "work-newer.jsonl"), JSON.stringify({ type: "user", sessionId: "work-newer" }) + "\n");
    const result = await call("switch-command", input);
    assert.equal(result.session.id, SESSION);
    assert.equal(result.posix, `CLAUDE_CONFIG_DIR='${to.dir}' claude --resume ${SESSION}`);
    assert.equal(result.powershell,
      `& { $old = $env:CLAUDE_CONFIG_DIR; try { $env:CLAUDE_CONFIG_DIR = '${to.dir}'; claude --resume ${SESSION} } finally { $env:CLAUDE_CONFIG_DIR = $old } }`);
    assert.equal(result.crosses, true);
    assert.match(result.notes[0], /from Personal to Acme/);
    // Leaving work resumes work's own session. The alt folder shares the default login, so that move crosses nothing.
    assert.equal((await call("switch-command", { tool: "claude", fromId: to.id, toId: from.id })).session.id, "work-newer");
    assert.equal((await call("switch-command", { ...input, toId: alt.id })).crosses, false);
    // A folder with no session of its own gives no command.
    assert.deepEqual(await call("switch-command", { tool: "claude", fromId: alt.id, toId: from.id }), { session: null });
    rmSync(join(to.dir, "projects"), { recursive: true });
    for (const bad of [undefined, null, "claude", [], { ...input, tool: "cursor" }]) await assert.rejects(call("switch-command", bad), /Unknown tool/);
    // A path, another tool's home and a folder added by hand that findHomes did not find are all refused, on either side.
    for (const id of [to.dir, "/etc", undefined, 7, account(state, "codex", "default").id, account(state, "claude", "side").id]) {
      await assert.rejects(call("switch-command", { ...input, toId: id }), /Unknown folder/);
      await assert.rejects(call("switch-command", { ...input, fromId: id }), /Unknown folder/);
    }
    await assert.rejects(call("switch-command", { ...input, toId: from.id }), /two different folders/);
  });

  await t.test("copySession copies between two known homes only", async () => {
    const from = account(state, "claude", "default");
    const to = account(state, "claude", "work");
    const input = { tool: "claude", fromId: from.id, toId: to.id, sessionId: SESSION };
    for (const bad of [{ ...input, fromId: from.dir }, { ...input, toId: to.dir }, { ...input, toId: join(root, "elsewhere") }]) {
      await assert.rejects(call("copy-session", bad), /Unknown folder/);
    }
    await assert.rejects(call("copy-session", { ...input, toId: from.id }), /two different folders/);
    await assert.rejects(call("copy-session", "claude"), /Unknown tool/);
    assert.match((await call("copy-session", { ...input, sessionId: "../../x" })).error, /session id/);
    assert.ok(!existsSync(join(to.dir, "projects")));
    const { copied } = await call("copy-session", input);
    assert.ok(copied.endsWith(join(".claude-work", "projects", "-work-app", `${SESSION}.jsonl`)));
    assert.ok(existsSync(copied));
    assert.equal((await call("copy-session", input)).same, true);
  });

  await t.test("Gemini CLI switching sets GEMINI_CLI_HOME and copies into a marked project folder", async () => {
    const from = account(state, "gemini", "default");
    const to = account(state, "gemini", "gwork");
    const input = { tool: "gemini", fromId: from.id, toId: to.id };
    const result = await call("switch-command", input);
    const outer = join(home, ".gemini-work");
    assert.deepEqual([result.session.id, result.posix, result.crosses], [SESSION, `GEMINI_CLI_HOME='${outer}' gemini --resume ${SESSION}`, true]);
    assert.equal(result.powershell,
      `& { $old = $env:GEMINI_CLI_HOME; try { $env:GEMINI_CLI_HOME = '${outer}'; gemini --resume ${SESSION} } finally { $env:GEMINI_CLI_HOME = $old } }`);
    assert.deepEqual(result.notes.slice(1, 3), ["The target folder needs its own copy of the session before the command can resume it.",
      "Run the command from the project's folder."]);
    assert.match(result.notes[3], /GEMINI_FORCE_ENCRYPTED_FILE_STORAGE/);
    // The target has never opened the project, so the copy makes its folder with the marker Gemini CLI looks for.
    const { copied } = await call("copy-session", { ...input, sessionId: SESSION });
    assert.equal(copied, join(realpathSync(to.dir), "tmp", "app", "chats", GEMINI_CHAT));
    assert.equal(readFileSync(join(to.dir, "tmp", "app", ".project_root"), "utf8"), "/work/app");
    // Leaving the work folder now resumes the copy there, back in the default folder.
    assert.equal((await call("switch-command", { tool: "gemini", fromId: to.id, toId: from.id })).posix, `GEMINI_CLI_HOME='${home}' gemini --resume ${SESSION}`);
    await assert.rejects(call("switch-command", { ...input, toId: account(state, "claude", "work").id }), /Unknown folder/);
  });

  await t.test("projectPlan answers with cards and a pick for a named project only", async () => {
    for (const bad of [undefined, "", 7, { project: "x" }, "x".repeat(513)]) await assert.rejects(call("project-plan", bad), /Unknown project/);
    const plan = await call("project-plan", "/work/app");
    assert.ok(Array.isArray(plan.cards));
    assert.deepEqual([plan.pick.id, plan.pick.title], ["pick", "Suggested"]);
  });

  await t.test("the fit survey opens one fixed address, and its settings start from their defaults", async () => {
    const saved = () => JSON.parse(readFileSync(join(profile, "settings.json"), "utf8"));
    // The seeded settings had no first-run time, as 1.0.5 wrote them, so the week before the prompt starts at this launch.
    assert.ok(saved().firstRunAt >= now && saved().firstRunAt <= Date.now());
    assert.deepEqual([saved().surveyDismissed, state.survey], [false, false]);
    // Whatever the window passes, only the constant is opened.
    await call("open-survey", "https://example.com/");
    assert.deepEqual(opened.slice(2), ["https://github.com/Arittra-Bag/UsageHarbor/issues/new?template=fit-survey.yml"]);
    assert.deepEqual([saved().surveyDismissed, (await call("state", 7)).survey], [true, false]);
  });

  await t.test("advice setting saves named choices and refreshes suggestions", async () => {
    assert.equal((await call("state")).settings.adviceLevel, "balanced");
    await assert.rejects(call("set-setting", "adviceLevel", "invalid"), /advice level/);
    const before = await call("suggestions");
    await call("set-setting", "adviceLevel", "off");
    assert.equal(JSON.parse(readFileSync(join(profile, "settings.json"), "utf8")).adviceLevel, "off");
    const after = await call("suggestions");
    assert.notEqual(after, before);
    assert.deepEqual(after.logAdvice, []);
    for (const level of ["fewer", "more", "balanced"]) {
      await call("set-setting", "adviceLevel", level);
      assert.equal((await call("state")).settings.adviceLevel, level);
    }
  });

  await t.test("suggestions show the Codex check's banked resets, and only role table pages open", async () => {
    const { tools } = await call("suggestions");
    const codex = tools.find(tool => tool.tool === "codex");
    assert.equal(codex.name, "Codex");
    // Each Claude Code seat has a plan, the default account's first. The work folder has the most room, so the card
    // shows its plan, whose lines start Claude Code in that folder.
    const claude = tools.find(tool => tool.tool === "claude-code");
    assert.deepEqual(claude.plans.map(plan => plan.seat), [hash("org-home"), hash("org-work")]);
    assert.equal(claude.seat, hash("org-work"));
    assert.equal(claude.main.start.posix, `CLAUDE_CONFIG_DIR='${join(home, ".claude-work")}' claude --model claude-sonnet-5-5`);
    assert.match(codex.resets[0], /^2 banked resets\. The first expires on [A-Z][a-z]+ \d{1,2}\.$/);
    // The banked resets sit in the reading without any account detail.
    const db = new DatabaseSync(join(profile, "usage.sqlite"), { readOnly: true });
    const value = db.prepare("SELECT value FROM seat_limits WHERE source = 'codex'").all().map(row => JSON.parse(row.value)).find(found => found.origin === "codex-check");
    db.close();
    assert.deepEqual([value.resetCredits.count, Object.keys(value.resetCredits.credits[0])], [2, ["type", "expiresAt"]]);
    for (const bad of ["https://example.com/", "file:///etc/hosts", undefined, { url: "x" }]) await assert.rejects(call("open-source", bad), /Unknown page/);
    await call("open-source", "https://code.claude.com/docs/en/costs");
    await call("open-source", "https://github.com/Arittra-Bag/UsageHarbor#editor-add-ons");
    assert.deepEqual(opened.slice(3), ["https://code.claude.com/docs/en/costs", "https://github.com/Arittra-Bag/UsageHarbor#editor-add-ons"]);
  });

  // The last tests quit the app above and start it again over other profiles, so the seeded settings stay as they were.
  const relaunch = async (name, seeded, appVersion = null) => {
    events.get("will-quit")();
    put(join(root, name, "settings.json"), seeded);
    process.env.USAGE_HARBOR_HOME = join(root, name);
    delete require.cache[main];
    handlers.clear();
    const pkg = require.cache[require.resolve("../package.json")];
    const version = pkg.exports.version;
    if (appVersion) pkg.exports.version = appVersion;
    try { require(main); } finally { pkg.exports.version = version; }
    while (!handlers.has("harbor:sync-folder-now")) await new Promise(done => setTimeout(done, 10));
  };

  await t.test("the notice starts at 2.3 and new installs are marked only from 2.3", { timeout: 10000 }, async () => {
    const config = { onboarded: true, autoPrices: false, checkUpdates: false };
    await relaunch("notice", config, "2.2.0");
    assert.equal((await call("state", 7)).whatsNew, false);
    await relaunch("notice", config, "2.3.0");
    assert.equal((await call("state", 7)).whatsNew, true);
    await assert.rejects(call("set-setting", "whatsNewSeen", "2.4.0"), /Unknown/);
    await call("set-setting", "whatsNewSeen", "2.3.0");
    const saved = JSON.parse(readFileSync(join(root, "notice", "settings.json"), "utf8"));
    assert.equal(saved.whatsNewSeen, "2.3.0");
    await relaunch("notice", saved, "2.3.1");
    assert.equal((await call("state", 7)).whatsNew, false);
    await relaunch("new-user", { ...config, onboarded: false }, "2.2.0");
    await call("finish-onboarding");
    const oldInstall = JSON.parse(readFileSync(join(root, "new-user", "settings.json"), "utf8"));
    assert.notEqual(oldInstall.whatsNewSeen, "2.3.0");
    await relaunch("new-user", oldInstall, "2.3.0");
    assert.equal((await call("state", 7)).whatsNew, true);
    await relaunch("new-install", { ...config, onboarded: false }, "2.3.0");
    await call("finish-onboarding");
    assert.equal((await call("state", 7)).whatsNew, false);
  });

  await t.test("the survey prompt stays off until onboarding is done, even a week after the first run", { timeout: 10000 }, async () => {
    const survey = async onboarded => {
      await relaunch("fresh", { onboarded, autoPrices: false, checkUpdates: false, firstRunAt: Date.now() - 8 * 24 * HOUR });
      return (await call("state", 7)).survey;
    };
    // The same first-run time shows the prompt once onboarding is done, so only the onboarding check keeps it off.
    assert.deepEqual([await survey(false), await survey(true)], [false, true]);
  });

  await t.test("a launch checks for a release once the last check is over ten minutes old", { timeout: 10000 }, async () => {
    const asked = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async url => { asked.push(String(url)); return { ok: false }; };
    try {
      const launch = async minutes => {
        await relaunch("updates", { onboarded: true, autoPrices: false, checkUpdates: true, updatesCheckedAt: Date.now() - minutes * 60000 });
        return asked.splice(0).filter(url => url.startsWith("https://api.github.com/")).length;
      };
      // The hourly checks after launch run from a timer, so only the launch rule shows here.
      assert.deepEqual([await launch(9), await launch(11)], [0, 1]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  await t.test("a folder that shares the login of any default Claude folder keeps that seat a default account", { timeout: 10000 }, async () => {
    // CLAUDE_CONFIG_DIR names a second default folder, on another login than ~/.claude. A folder beside ~/.claude
    // shares that login and has the fresher reading, so its reading is the one stored for the seat.
    const named = join(root, "named");
    put(join(named, ".claude.json"), { oauthAccount: login("org-named", "Beta", "claude_team"), cachedUsageUtilization: usage(40) });
    put(join(home, ".claude-beta", ".claude.json"), { oauthAccount: login("org-named", "Beta", "claude_team"), cachedUsageUtilization: usage(41, now - 30000) });
    // A folder whose login names no email has no login to compare, so it is never taken for another folder's.
    const { emailAddress, ...noEmail } = login("org-named", "Beta", "claude_team");
    put(join(home, ".claude-bare", ".claude.json"), { oauthAccount: noEmail });
    process.env.CLAUDE_CONFIG_DIR = named;
    await relaunch("seats", { onboarded: true, autoPrices: false, checkUpdates: false });
    const logins = Object.fromEntries((await call("state", 30)).accounts.filter(found => found.kind === "claude").map(found => [found.dir === named ? "named" : found.label, found.login]));
    assert.deepEqual([logins.named === logins.beta, logins.bare, typeof logins.beta], [true, null, "string"]);
    delete process.env.CLAUDE_CONFIG_DIR;
    const db = new DatabaseSync(join(root, "seats", "usage.sqlite"), { readOnly: true });
    const rows = db.prepare("SELECT is_default AS isDefault, value FROM seat_limits WHERE source = 'claude' AND seat = ?").all(hash("org-named"));
    db.close();
    assert.deepEqual(rows.map(row => [row.isDefault, JSON.parse(row.value).windows[0].usedPercent]), [[1, 41]]);
  });

  await t.test("weekly digest save handles cancellation, formats, overwrite confirmation and errors", async () => {
    const file = join(root, "digest.html");
    writeFileSync(file, "existing");
    saveResult = { canceled: true, filePath: file };
    assert.equal(await call("export-weekly-digest"), null);
    assert.equal(readFileSync(file, "utf8"), "existing");
    assert.deepEqual(saveOptions.properties, ["showOverwriteConfirmation"]);
    assert.deepEqual(saveOptions.filters.map(filter => filter.extensions[0]), ["md", "html"]);

    saveResult = { canceled: false, filePath: file };
    assert.equal(await call("export-weekly-digest"), file);
    assert.match(readFileSync(file, "utf8"), /^<!doctype html>/);
    const markdown = join(root, "digest.md");
    saveResult = { canceled: false, filePath: markdown };
    assert.equal(await call("export-weekly-digest"), markdown);
    assert.match(readFileSync(markdown, "utf8"), /^# Usage Harbor weekly digest/);
    saveResult = { canceled: false, filePath: root };
    await assert.rejects(call("export-weekly-digest"));
  });

  await t.test("v2.3 wiring: pricedBy reprice, check-updates-now, trayTitleMode and export-summary", { timeout: 10000 }, async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ tag_name: "v99.1.0", html_url: `${releases}tag/v99.1.0`, assets: [] }),
    });
    try {
      await relaunch("v23", { onboarded: true, autoPrices: false, checkUpdates: false, pricedBy: "0.0.1" });
      const savedAfter = JSON.parse(readFileSync(join(root, "v23", "settings.json"), "utf8"));
      assert.equal(savedAfter.pricedBy, require("../package.json").version);
      assert.ok(savedAfter.deviceId);

      const upd = await call("check-updates-now");
      assert.equal(upd.checked, true);
      assert.equal(upd.update.version, "99.1.0");

      await call("set-setting", "trayTitleMode", "both");
      assert.equal((await call("state", 30)).settings.trayTitleMode, "both");
      await assert.rejects(call("set-setting", "trayTitleMode", "invalid"), /menu bar mode/);

      const { compareModelOptions: options, compareModelProviders: providers } = (await call("state", 30)).settings;
      assert.ok(options.length > 10);
      assert.ok(options.some(model => typeof providers[model] === "string"), "the picker gets each listed model's provider");
      await call("set-setting", "compareModels", options.slice(0, 10));
      assert.deepEqual((await call("state", 30)).settings.compareModels, options.slice(0, 10));
      await assert.rejects(call("set-setting", "compareModels", options.slice(0, 11)), /model/i);
      await assert.rejects(call("set-setting", "compareModels", ["not-a-model"]), /model/i);
      await call("set-setting", "compareModels", []);
      assert.deepEqual((await call("state", 30)).settings.compareModels, []);

      const exported = await call("export-summary", "markdown", 30, false);
      assert.match(exported.text, /^# Usage Harbor Summary/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  await t.test("model comparison IPC excludes calls with missing cache counts", async () => {
    const before = await call("model-comparison", 7);
    const db = new DatabaseSync(join(root, "v23", "usage.sqlite"));
    try {
      const insert = db.prepare(`INSERT INTO calls (source, ext_id, at, model, endpoint, status, input, output, cached, cache_write, cache_write_1h)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      const at = new Date(Date.now() - 60000).toISOString();
      insert.run("claude-code", "compare-complete", at, "fixture", "claude-code", 200, 100, 10, 0, 0, 0);
      insert.run("claude-code", "compare-incomplete", at, "fixture", "claude-code", 200, 100, 10, null, 0, 0);
    } finally {
      db.close();
    }
    const after = await call("model-comparison", 7);
    assert.equal(after.calls, before.calls + 1);
    assert.equal(after.incomplete, before.incomplete + 1);
    await assert.rejects(call("model-comparison", "7"), /Invalid comparison range/);
    const bad = { sender: {}, senderFrame: { url: page, parent: null } };
    await assert.rejects(handlers.get("harbor:model-comparison")(bad, 7), /Invalid desktop caller/);
  });

  await t.test("the cost estimate starts from the ledger's usual session and prices it with typed prices", async () => {
    const db = new DatabaseSync(join(root, "v23", "usage.sqlite"));
    try {
      const insert = db.prepare(`INSERT INTO calls (source, ext_id, at, model, endpoint, status, input, output, cached, cache_write, cache_write_1h, session, cost)
        VALUES ('codex', ?, ?, 'estimate-fixture', 'codex', 200, 1000, 100, 0, 0, 0, ?, 1)`);
      for (let i = 0; i < 300; i++) insert.run(`estimate-${i}`, new Date(Date.now() - 3600000 + i * 1000).toISOString(), `estimate-session-${i % 3}`);
    } finally {
      db.close();
    }
    const { days, tool, start } = await call("estimate-start");
    assert.deepEqual([days, tool, start.model, start.calls, start.input], [30, "codex", "estimate-fixture", 100, 1000]);
    assert.equal((await call("estimate-run", start)).status, "unavailable");
    await call("save-price", "estimate-fixture", 1, null, 10);
    const found = await call("estimate-run", start);
    assert.deepEqual([found.status, found.custom], ["estimated", true]);
    assert.ok(Math.abs(found.middle - 0.2) < 1e-9);
    await call("set-cap", "check-fixture", 0.1);
    const { targets } = await call("run-check", start, null);
    assert.ok(targets.some(item => item.id === "relay:check-fixture"));
    // The estimate is worked out again in main, so a figure or a cap from the window changes nothing.
    const checked = await call("run-check", { ...start, calls: 99, status: "estimated", high: 0, cap: 100 }, "relay:check-fixture");
    assert.equal(checked.answer, "may not fit");
    assert.match(checked.reasons[0], /^The high estimate of \$0\.20 is more than the \$0\.10 left/);
    // The unedited numbers count what the session was recorded at, 100 calls of $1, as that is more than the estimate.
    const real = await call("run-check", start, "relay:check-fixture");
    assert.equal(real.answer, "may not fit");
    assert.match(real.reasons[0], /^The \$100\.00 recorded for the main agent in your usual session is more than the \$0\.10 left/);
    // One more session holds a subagent, so main adds what it cost to the unedited numbers and to no others.
    const more = new DatabaseSync(join(root, "v23", "usage.sqlite"));
    try {
      const insert = more.prepare(`INSERT INTO calls (source, ext_id, at, model, endpoint, status, input, output, cached, cache_write, cache_write_1h, session, agent, cost)
        VALUES ('codex', ?, ?, 'estimate-fixture', 'codex', 200, 1000, 100, 0, 0, 0, ?, 'subagent', 2)`);
      for (let i = 0; i < 3; i++) insert.run(`estimate-agent-${i}`, new Date(Date.now() - 3600000 + i * 1000).toISOString(), `estimate-session-${i}`);
    } finally {
      more.close();
    }
    await call("set-cap", "check-fixture", 1);
    const again = (await call("estimate-start")).start;
    assert.equal(again.subagents.calls, 1);
    const whole = await call("run-check", { ...again, subagents: null }, "relay:check-fixture");
    assert.equal(whole.answer, "may not fit");
    assert.match(whole.reasons[0], /plus \$2\.00 for the subagents in your usual session/);
    // The card learns from main, by the same comparison, whether these are the usual session's numbers.
    assert.equal((await call("estimate-run", again)).usual, true);
    assert.equal((await call("estimate-run", { ...again, calls: again.calls + 1 })).usual, false);
    const own = await call("run-check", { ...again, calls: again.calls + 1 }, "relay:check-fixture");
    assert.equal(own.answer, "fits");
    assert.match(own.reasons.at(-1), /subagents are not included/);
    await call("set-setting", "relayPaused", true);
    const paused = await call("run-check", start, "relay:check-fixture");
    assert.equal(paused.answer, "unknown");
    assert.match(paused.reasons[0], /relay is paused/);
    await call("set-setting", "relayPaused", false);
    await call("set-cap", "check-fixture", null);
    await call("save-price", "estimate-fixture", null, null, null);
    await assert.rejects(call("estimate-run", { ...start, calls: 0 }), /number of calls/);
  });

  await t.test("the workload forecast starts from the same session and prices it with typed prices", async () => {
    const { days, tool, start: { stages, session } } = await call("workload-start");
    assert.deepEqual([days, tool, stages.length, stages[0].model, stages[0].calls, stages[0].input, stages[1].calls], [30, "codex", 2, "estimate-fixture", 100, 1000, 1]);
    assert.equal(session, null);
    assert.equal((await call("workload-run", { stages, times: 1 })).status, "unavailable");
    await call("save-price", "estimate-fixture", 1, null, 10);
    const found = await call("workload-run", { stages, times: 3 });
    assert.deepEqual([found.status, found.custom], ["estimated", true]);
    // 100 main agent calls and 1 subagent call of 1,000 in at $1 and 100 out at $10 per 1M, three times.
    assert.ok(Math.abs(found.expected - 0.606) < 1e-9);
    await call("save-price", "estimate-fixture", null, null, null);
    await assert.rejects(call("workload-run", { stages, times: 991 }), /can be at most 990 here/);
    await assert.rejects(call("workload-run", null), /at least one stage/);
  });

  await t.test("the start answers are kept while nothing changes, and new usage is in the next one", async () => {
    const first = await call("estimate-start");
    assert.equal(await call("estimate-start"), first);
    assert.equal(await call("workload-start"), await call("workload-start"));
    // A refresh of the window reads through its own connection, which keeps these answers and the Suggestions.
    const suggested = await call("suggestions");
    for (let i = 0; i < 2; i++) await call("state", 30);
    assert.equal(await call("estimate-start"), first);
    assert.equal(await call("suggestions"), suggested);
    // Numbers typed back are still the usual session's when the page opened on a kept answer.
    const usual = async request => (await call("estimate-run", request)).usual;
    assert.deepEqual([await usual(first.start), await usual({ ...first.start, calls: first.start.calls + 1 }), await usual({ ...first.start })], [true, false, true]);
    // A relay call the ledger saves.
    await fetch(`http://127.0.0.1:${port}/v1/responses`, { method: "POST", headers: { authorization: "Bearer sk-test" }, body: "no" });
    const next = await call("estimate-start");
    assert.notEqual(next, first);
    assert.deepEqual(next, first);
  });

  await t.test("the first error in the log reaches the open window, and the next ones do not refresh it", async () => {
    const realFetch = globalThis.fetch;
    const send = webContents.send;
    const sent = [];
    const waited = async () => { sent.length = 0; await new Promise(done => setTimeout(done, 1200)); return sent.length; };
    webContents.send = name => sent.push(name);
    try {
      assert.equal((await call("state", 30)).errorLog, false);
      // What earlier steps announced goes out first.
      await waited();
      assert.equal(await waited(), 0);
      // A failed update check tells the window nothing by itself.
      globalThis.fetch = async () => { throw new Error("fetch failed"); };
      await call("check-updates-now");
      assert.equal(await waited(), 1);
      assert.equal((await call("state", 30)).errorLog, true);
      globalThis.fetch = async () => { throw new Error("socket closed"); };
      await call("check-updates-now");
      assert.equal(await waited(), 0);
    } finally {
      globalThis.fetch = realFetch;
      webContents.send = send;
    }
  });

  await t.test("usage the ledger cannot save is written to the error log", async () => {
    const db = new DatabaseSync(join(root, "v23", "usage.sqlite"));
    try {
      db.exec("CREATE TRIGGER no_room BEFORE INSERT ON calls BEGIN SELECT RAISE(ABORT, 'no room'); END");
      await fetch(`http://127.0.0.1:${port}/v1/responses`, { method: "POST", headers: { authorization: "Bearer sk-test" }, body: "no" });
      db.exec("DROP TRIGGER no_room");
    } finally {
      db.close();
    }
    assert.match(readFileSync(join(root, "v23", "error.log"), "utf8"), /saving usage\b.*no room/);
  });

  await t.test("what if starts on the most used model and prices the change with typed prices", async () => {
    await call("save-price", "estimate-fixture", 1, 0.1, 10);
    const now = await call("what-if", 7, { model: null, cacheShare: null, maxInput: null });
    assert.deepEqual([now.model, now.custom, now.difference], ["estimate-fixture", true, 0]);
    const compared = (await call("model-comparison", 7)).models.find(item => item.model === "estimate-fixture");
    assert.equal(now.baseline, compared.cost);
    const less = await call("what-if", 7, { model: null, cacheShare: 0.5, maxInput: null });
    assert.equal(less.baseline, now.baseline);
    assert.ok(less.difference < 0);
    await call("save-price", "estimate-fixture", null, null, null);
    await assert.rejects(call("what-if", 7, { cacheShare: 2 }), /from 0% to 100%/);
  });
});

// main.cjs again, with the real remote.cjs except ssh: each sync waits until the test ends it, and so does each read.
test("the server wiring", async t => {
  const root = mkdtempSync(join(tmpdir(), "harbor-servers-"));
  const home = join(root, "home");
  const profile = join(root, "profile");
  put(join(home, ".codex", "config.toml"), "");
  put(join(home, ".codex-work", "config.toml"), "");
  put(join(profile, "settings.json"), { onboarded: true, autoPrices: false, checkUpdates: false, serverSyncEvery: "bad" });
  const realRemote = require("../desktop/remote.cjs");
  // A quit during the sync of a removed server left this mirror with no saved server.
  const orphan = join(profile, "remote", realRemote.hostId("gone"));
  put(join(orphan, ".claude", "projects", "p", "a.jsonl"), "{}\n");
  const port = await new Promise(done => {
    const server = net.createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => done(port)); });
  });
  const savedEnv = { ...process.env };
  Object.assign(process.env, { USAGE_HARBOR_HOME: profile, USAGE_HARBOR_SCAN_HOME: home, USAGE_HARBOR_PORT: String(port), PATH: join(root, "bin") });
  for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "GEMINI_CLI_HOME"]) delete process.env[name];

  const handlers = new Map();
  const events = new Map();
  const paths = {};
  const webContents = { send() {}, setWindowOpenHandler() {}, on() {}, session: { setPermissionRequestHandler() {} } };
  const electron = {
    app: { setPath: (name, value) => { paths[name] = value; }, getPath: name => paths[name] ?? root, isPackaged: false,
      requestSingleInstanceLock: () => true, on: (name, fn) => events.set(name, fn), whenReady: () => Promise.resolve(), quit() {},
      getLoginItemSettings: () => ({}), setLoginItemSettings() {}, setAppUserModelId() {}, getLocale: () => "en-US" },
    BrowserWindow: class {
      constructor() { this.webContents = webContents; }
      isDestroyed() { return false; } isMinimized() { return false; } once() {} on() {} loadFile() {} show() {} focus() {} setBackgroundColor() {}
    },
    Menu: { setApplicationMenu() {}, buildFromTemplate: items => items },
    Notification: class { static isSupported() { return true; } show() {} },
    nativeTheme: { shouldUseDarkColors: false, themeSource: "system", on() {} },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    dialog: { showErrorBox: (...args) => { throw new Error(args.join(" ")); }, showOpenDialog: async () => dialogAnswer },
    shell: { openExternal: async () => {} },
  };
  // What the key file dialog answers with.
  let dialogAnswer = { canceled: true, filePaths: [] };
  const runs = [];
  const syncs = [];
  const probes = [];
  let probeFail = null;
  const pending = list => given => new Promise((resolve, reject) => { list.push({ given, resolve, reject }); });
  const stubs = [[require.resolve("electron"), electron],
    [require.resolve("../desktop/importers/host.cjs"), { runImport: pending(runs) }],
    [require.resolve("../desktop/codex-check.cjs"), { checkCodex: async () => ({ error: "codex-missing" }) }],
    // The connection test passes unless the test sets probeFail, the sentence ssh's failure would give.
    [require.resolve("../desktop/remote.cjs"), { ...realRemote, sync: pending(syncs),
      probe: async given => { probes.push(given); if (probeFail) throw new Error(probeFail); } }]];
  const main = installStubs(t, stubs, { events, savedEnv, root });
  require(main);
  while (!handlers.has("harbor:open-release")) await new Promise(done => setTimeout(done, 10));
  const page = pathToFileURL(join(__dirname, "..", "desktop", "index.html")).href;
  const call = async (name, ...args) => handlers.get("harbor:" + name)({ sender: webContents, senderFrame: { url: page, parent: null } }, ...args);
  const settle = () => new Promise(done => setTimeout(done, 30));
  const saved = host => JSON.parse(readFileSync(join(profile, "settings.json"), "utf8")).servers.find(server => server.host === host);
  const mirrorFile = (sync, name) => put(join(sync.given.dir, ".claude", "projects", "p", name), "{}\n");

  await t.test("a mirror no saved server owns is deleted at launch", () => assert.equal(existsSync(orphan), false));

  await t.test("an unknown saved server pace loads as Auto and the Sync servers setting persists valid choices", async () => {
    assert.equal((await call("state", 30)).settings.serverSyncEvery, "auto");
    await assert.rejects(call("set-setting", "serverSyncEvery", "bad"), /Unknown server sync interval/);
    for (const choice of ["5min", "30min", "hour", "manual", "auto"]) {
      await call("set-setting", "serverSyncEvery", choice);
      assert.equal((await call("state", 30)).settings.serverSyncEvery, choice);
      assert.equal(JSON.parse(readFileSync(join(profile, "settings.json"), "utf8")).serverSyncEvery, choice);
    }
    assert.equal(syncs.length, 0);
  });

  await t.test("a sync that ends during a full read gets a full read after it, over the new mirror", async () => {
    assert.equal(runs.length, 1);
    await call("add-server", "box");
    mirrorFile(syncs[0], "a.jsonl");
    syncs[0].resolve({ files: 1 });
    await settle();
    assert.equal(runs.length, 1);
    runs[0].resolve({ sources: [] });
    await settle();
    assert.equal(runs.length, 2);
    assert.equal(runs[1].given.only, undefined);
    assert.ok(runs[1].given.extraRoots.some(folder => folder.label === "box" && folder.source === "claude-code"));
    runs[1].resolve({ sources: [] });
    await settle();
    assert.equal(runs.length, 2);
    assert.ok(saved("box").syncedAt);
    assert.equal((await call("state", 30)).servers.find(server => server.host === "box").autoSyncMinutes, 5);
  });

  await t.test("a failed sync keeps no sync time and says why", async () => {
    await call("add-server", "bad");
    syncs.at(-1).reject(new Error("The server did not answer."));
    await settle();
    assert.deepEqual([saved("bad").syncedAt, saved("bad").error], [null, "The server did not answer."]);
    assert.equal((await call("state", 30)).servers.find(server => server.host === "bad").error, "The server did not answer.");
  });

  await t.test("a partial copy explains the skipped files and retries from the previous sync", async () => {
    const id = realRemote.hostId("box");
    const previous = saved("box").syncedAt;
    const first = call("sync-server", id);
    await settle();
    syncs.at(-1).resolve({ files: 0, oversized: 1, torn: 1 });
    await first;
    const row = (await call("state", 30)).servers.find(server => server.host === "box");
    assert.equal(row.error, null);
    assert.match(row.note, /200 MB.*next sync will retry/);
    assert.equal(saved("box").syncedAt, previous);
    const next = call("sync-server", id);
    await settle();
    assert.equal(syncs.at(-1).given.since, previous);
    syncs.at(-1).resolve({ files: 0, oversized: 0, torn: 0 });
    await next;
    assert.equal((await call("state", 30)).servers.find(server => server.host === "box").note, null);
  });

  const key = join(root, "keys", "id_test");
  put(key, "not a real key");
  // The key as one shell word, by the quoting rule in remote.cjs, so a temp path with a space still matches.
  const keyWord = process.platform === "win32" ? (/^[\w@%+=:,.\\/~-]+$/.test(key) ? key : `"${key}"`)
    : (/^[\w@%+=:,./~-]+$/.test(key) ? key : `'${key.replace(/'/g, "'\\''")}'`);

  await t.test("only the key file the dialog chose goes to a test, never another path the window sends", async () => {
    const other = join(root, "keys", "id_other");
    put(other, "not a real key");
    const tested = probes.length;
    // No key chosen yet, then one chosen: any other existing file is refused before stat or ssh sees it.
    await assert.rejects(call("add-server", "me@nokey", key), /Choose the key file again/);
    dialogAnswer = { canceled: false, filePaths: [key] };
    assert.equal(await call("choose-key-file"), key);
    // A closed dialog keeps the key chosen before.
    dialogAnswer = { canceled: true, filePaths: [] };
    assert.equal(await call("choose-key-file"), null);
    for (const bad of [other, "\\\\host\\share\\k", "//host/share/k"]) await assert.rejects(call("add-server", "other", bad), /Choose the key file again/);
    assert.equal(probes.length, tested);
  });

  await t.test("a failed connection test saves nothing, starts no sync and gives the steps for that failure", async () => {
    probeFail = realRemote.explain("me@nokey: Permission denied (publickey).", 255);
    const before = syncs.length;
    const result = await call("add-server", "me@nokey", key);
    assert.equal(result.error, probeFail);
    assert.equal(result.steps[0].command, `ssh -i ${keyWord} me@nokey true`);
    assert.deepEqual([saved("me@nokey"), syncs.length], [undefined, before]);

    probeFail = realRemote.explain("", 1, true);
    const bare = await call("add-server", "bare-box");
    assert.match(bare.error, /code 1.*ssh printed nothing/);
    assert.deepEqual(bare.steps.map(step => step.text), [
      "By default, ssh logs in with this computer's user name. If the server uses a different name, type name@bare-box.",
    ]);
    assert.deepEqual([saved("bare-box"), syncs.length], [undefined, before]);
    // A host can be a plain word, so only its name in the call to the error log keeps it out of there.
    probeFail = "Could not resolve hostname zebra";
    assert.equal((await call("add-server", "ann@zebra")).error, probeFail);
    const log = readFileSync(join(profile, "error.log"), "utf8");
    assert.match(log, /server test\b.*Could not resolve hostname \(server\)/);
    assert.doesNotMatch(log, /zebra/);
    // A bad key path is refused before any test runs.
    const tested = probes.length;
    for (const bad of ["relative/key", "-oProxyCommand=x", join(root, "keys")]) await assert.rejects(call("add-server", "other", bad), /Choose the key file again/);
    assert.equal(probes.length, tested);
    probeFail = null;
    // A host with a port is a failed test with its steps, not a handler error, and it reaches no ssh.
    for (const host of ["127.0.0.1:1", "deployer@127.0.0.1:1"]) {
      const port = await call("add-server", host);
      assert.match(port.error, /A port needs a Host entry/);
      assert.equal(port.steps.length, 3);
      assert.deepEqual([saved(host), probes.length], [undefined, tested]);
    }
  });

  await t.test("a passing test saves the server with its key and starts its first sync, which uses the key", async () => {
    const result = await call("add-server", "keyed", key);
    assert.deepEqual([probes.at(-1).host, probes.at(-1).key], ["keyed", key]);
    assert.deepEqual([result.host, saved("keyed").key], ["keyed", key]);
    assert.deepEqual([syncs.at(-1).given.host, syncs.at(-1).given.key], ["keyed", key]);
    // A Problem row shows the steps for its error, with the stored key, and retries with Sync now.
    syncs.at(-1).reject(new Error(realRemote.explain("Permission denied (publickey).", 255)));
    await settle();
    const row = (await call("state", 30)).servers.find(server => server.host === "keyed");
    assert.equal(row.steps[0].command, `ssh -i ${keyWord} keyed true`);
    assert.match(row.steps.at(-1).text, /Remove this server/);
    // A server added without a key is saved as before, with no key field.
    await call("add-server", "plain");
    assert.equal("key" in saved("plain"), false);
    assert.equal(syncs.at(-1).given.key, undefined);
    syncs.at(-1).resolve({ files: 0 });
    await settle();
    // It answered but holds no tool logs yet: connected, not a problem.
    const plain = (await call("state", 30)).servers.find(server => server.host === "plain");
    assert.deepEqual([plain.error, plain.empty, plain.steps, plain.autoSyncMinutes], [null, true, null, 30]);
    assert.equal((await call("state", 30)).servers.find(server => server.host === "box").empty, false);
  });

  await t.test("a server removed during its sync leaves no mirror, and cannot come back until that sync ends", async () => {
    await call("add-server", "work");
    const sync = syncs.at(-1);
    mirrorFile(sync, "a.jsonl");
    await call("remove-server", realRemote.hostId("work"));
    await assert.rejects(call("add-server", "work"), /still finishing its last sync/);
    // The copy goes on after the removal and writes the folder again.
    mirrorFile(sync, "b.jsonl");
    sync.resolve({ files: 2 });
    await settle();
    assert.deepEqual([existsSync(sync.given.dir), saved("work")], [false, undefined]);
    // Added again once it ended, the server is copied from the start.
    await call("add-server", "work");
    assert.equal(syncs.at(-1).given.since, null);
    syncs.at(-1).resolve({ files: 0 });
    await settle();
  });

  await t.test("a folder added from the found homes never takes a server's name", async () => {
    const found = (await call("state", 30)).accounts.find(account => account.kind === "codex" && account.label === "work");
    assert.equal((await call("add-home", "codex", found.id)).label, "work 2");
    for (const run of runs.slice(2)) run.resolve({ sources: [] });
    await settle();
  });
});
