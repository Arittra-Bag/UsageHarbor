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

test("saved digests account for component-only records without identifiers", async t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-components-"));
  const home = join(dir, "home");
  mkdirSync(home);
  const ledger = openLedger(join(dir, "usage.sqlite"));
  try {
    const base = { source: "codex", at: new Date().toISOString(), model: "private@example.test", project: "/private/folder", session: "session-secret" };
    ledger.insert([{ ...base, cached: 17 }, { ...base, cacheWrite: 19 }, { ...base, cacheWrite1h: 23 }, { ...base, reasoning: 29 }]);
  } finally { ledger.close(); }
  const saved = { ...process.env }, handlers = new Map(), events = new Map(), paths = {};
  let cleanup = () => {};
  t.after(() => { cleanup(); rmSync(dir, { recursive: true, force: true }); });
  const check = (text, html) => {
    assert.match(text, /Cached tokens: 17(?:<|\n)/);
    assert.match(text, /Unpriced calls: 4(?:<|\n)/);
    assert.match(text, /Token counts are known subtotals and may omit unreported counts\./);
    assert.doesNotMatch(text, /private|example\.test|session-secret/);
    if (html) assert.match(text, /<p>Token counts are known subtotals and may omit unreported counts\.<\/p><\/body><\/html>\n$/);
  };
  for (const html of [false, true]) {
    const args = [join(__dirname, "../cli/usage-harbor.cjs"), "digest", "--week", ...(html ? ["--html"] : [])];
    const result = spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8", env: { PATH: saved.PATH, HOME: home, USERPROFILE: home, USAGE_HARBOR_DATA: dir, NODE_NO_WARNINGS: "1" } });
    assert.equal(result.status, 0, result.stderr);
    check(readFileSync(join(dir, `usage-harbor-weekly-digest.${html ? "html" : "md"}`), "utf8"), html);
  }
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ onboarded: true, autoPrices: false, checkUpdates: false, pricedBy: require("../package.json").version }));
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
  cleanup = () => {
    events.get("will-quit")?.();
    for (const id of [main, ...stubs.map(([id]) => id)]) delete require.cache[id];
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  };
  require(main);
  for (let i = 0; i < 200 && (!handlers.has("harbor:export-weekly-digest") || !created); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(created && handlers.has("harbor:export-weekly-digest"));
  const page = pathToFileURL(join(__dirname, "../desktop/index.html")).href;
  for (const html of [false, true]) {
    const file = join(dir, `settings-digest.${html ? "html" : "md"}`);
    saveResult = { canceled: false, filePath: file };
    const result = await handlers.get("harbor:export-weekly-digest")({ sender: webContents, senderFrame: { url: page, parent: null } });
    assert.equal(result, file);
    check(readFileSync(file, "utf8"), html);
  }
});
