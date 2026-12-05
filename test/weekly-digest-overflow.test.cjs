"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { openLedger } = require("../desktop/ledger.cjs");

function fixture(t, first, second) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-overflow-"));
  let cleanup = () => {};
  t.after(() => { cleanup(); rmSync(dir, { recursive: true, force: true }); });
  const home = join(dir, "home");
  mkdirSync(home);
  const ledger = openLedger(join(dir, "usage.sqlite"));
  try {
    const now = new Date();
    now.setHours(12, 0, 0, 0);
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    ledger.insert([{ source: "codex", at: yesterday.toISOString(), ...first }, { source: "codex", at: now.toISOString(), ...second }]);
  } finally { ledger.close(); }
  return { dir, home, setCleanup: fn => { cleanup = fn; } };
}
function runCli(dir, home, html = false) {
  return spawnSync(process.execPath, [join(__dirname, "../cli/usage-harbor.cjs"), "digest", "--week", ...(html ? ["--html"] : [])], {
    cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, USAGE_HARBOR_DATA: dir, NODE_NO_WARNINGS: "1" },
  });
}

test("CLI rejects cross-day unsafe counts and infinite costs without replacing files", t => {
  for (const field of ["input", "cached", "output"]) {
    const { dir, home } = fixture(t, { [field]: Number.MAX_SAFE_INTEGER }, { [field]: 1 });
    for (const html of [false, true]) {
      const file = join(dir, `usage-harbor-weekly-digest.${html ? "html" : "md"}`);
      writeFileSync(file, "existing");
      const result = runCli(dir, home, html);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Digest count exceeds the safe integer range/);
      assert.equal(readFileSync(file, "utf8"), "existing");
    }
  }
  const { dir, home } = fixture(t, { input: 1, knownCost: 1e308 }, { input: 1, knownCost: 1e308 });
  const file = join(dir, "usage-harbor-weekly-digest.md");
  writeFileSync(file, "existing");
  const result = runCli(dir, home);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Digest cost exceeds the finite range/);
  assert.equal(readFileSync(file, "utf8"), "existing");
});

test("CLI retains the largest safe cross-day token subtotal", t => {
  const { dir, home } = fixture(t, { input: Number.MAX_SAFE_INTEGER - 10 }, { input: 10 });
  const result = runCli(dir, home);
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(join(dir, "usage-harbor-weekly-digest.md"), "utf8"), /Input tokens: 9007199254740991\n/);
});

test("Settings preserves an existing file when weekly aggregation overflows", async t => {
  const { dir, home, setCleanup } = fixture(t, { input: Number.MAX_SAFE_INTEGER }, { input: 1 });
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ onboarded: true, autoPrices: false, checkUpdates: false, pricedBy: require("../package.json").version }));
  const saved = { ...process.env }, handlers = new Map(), events = new Map(), paths = {};
  Object.assign(process.env, { HOME: home, USERPROFILE: home, USAGE_HARBOR_HOME: dir, USAGE_HARBOR_SCAN_HOME: home });
  let saveResult, created = false;
  const webContents = { send() {}, setWindowOpenHandler() {}, on() {}, session: { setPermissionRequestHandler() {} } };
  const electron = {
    app: { setPath: (name, value) => { paths[name] = value; }, getPath: name => paths[name] ?? dir, isPackaged: false,
      requestSingleInstanceLock: () => true, on: (name, fn) => events.set(name, fn), whenReady: () => Promise.resolve(), quit() {},
      getLoginItemSettings: () => ({}), setLoginItemSettings() {}, setAppUserModelId() {}, getLocale: () => "en-US" },
    BrowserWindow: class { constructor() { this.webContents = webContents; created = true; } isDestroyed() { return false; } isMinimized() { return false; } once() {} on() {} loadFile() {} show() {} focus() {} setBackgroundColor() {} },
    Menu: { setApplicationMenu() {}, buildFromTemplate: items => items },
    Notification: class { static isSupported() { return false; } },
    nativeTheme: { shouldUseDarkColors: false, themeSource: "system", on() {} },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    dialog: { showErrorBox: (...args) => { throw new Error(args.join(" ")); }, showSaveDialog: async () => saveResult },
    shell: { openExternal: async () => {} },
  };
  const stubs = [
    [require.resolve("electron"), electron],
    [require.resolve("../desktop/importers/host.cjs"), { runImport: async () => ({ sources: [] }) }],
    [require.resolve("../desktop/relay.cjs"), { startRelay: async () => ({ on() {}, close() {}, closeAllConnections() {} }) }],
  ];
  for (const [id, exports] of stubs) {
    const stub = new Module(id);
    Object.assign(stub, { filename: id, loaded: true, exports });
    require.cache[id] = stub;
  }
  const main = require.resolve("../desktop/main.cjs");
  setCleanup(() => {
    events.get("will-quit")?.();
    for (const id of [main, ...stubs.map(([id]) => id)]) delete require.cache[id];
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });
  require(main);
  for (let i = 0; i < 200 && (!handlers.has("harbor:export-weekly-digest") || !created); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(created && handlers.has("harbor:export-weekly-digest"));
  const page = pathToFileURL(join(__dirname, "../desktop/index.html")).href;
  for (const html of [false, true]) {
    const file = join(dir, `existing.${html ? "html" : "md"}`);
    writeFileSync(file, "existing");
    saveResult = { canceled: false, filePath: file };
    await assert.rejects(handlers.get("harbor:export-weekly-digest")({ sender: webContents, senderFrame: { url: page, parent: null } }), /Digest count exceeds the safe integer range/);
    assert.equal(readFileSync(file, "utf8"), "existing");
  }
});
