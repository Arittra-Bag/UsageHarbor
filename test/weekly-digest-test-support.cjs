"use strict";
const assert = require("node:assert/strict");
const Module = require("node:module");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

function runCli(dir, home, html = false) {
  return spawnSync(process.execPath, [join(__dirname, "../cli/usage-harbor.cjs"), "digest", "--week", ...(html ? ["--html"] : [])], {
    cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, USAGE_HARBOR_DATA: dir, NODE_NO_WARNINGS: "1" },
  });
}

async function settingsSaver(dir, home, setCleanup, options = {}) {
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ onboarded: true, autoPrices: false, checkUpdates: false, pricedBy: require("../package.json").version, ...options.settings }));
  const saved = { ...process.env }, handlers = new Map(), events = new Map(), paths = {};
  Object.assign(process.env, { HOME: home, USERPROFILE: home, USAGE_HARBOR_HOME: dir, USAGE_HARBOR_SCAN_HOME: home });
  let saveResult = { canceled: true }, created = false, resolveReady;
  const ready = new Promise(resolve => { resolveReady = resolve; });
  const checkReady = () => { if (created && handlers.has("harbor:export-weekly-digest")) resolveReady(); };
  const noop = () => undefined;
  const webContents = { send: noop, setWindowOpenHandler: noop, on: noop, session: { setPermissionRequestHandler: noop } };
  const electron = {
    app: { setPath: (name, value) => { paths[name] = value; }, getPath: name => paths[name] ?? dir, isPackaged: false,
      requestSingleInstanceLock: () => true, on: (name, fn) => events.set(name, fn), whenReady: () => Promise.resolve(), quit: noop,
      getLoginItemSettings: () => ({}), setLoginItemSettings: noop, setAppUserModelId: noop, getLocale: () => "en-US" },
    BrowserWindow: class { constructor() { this.webContents = webContents; created = true; checkReady(); } isDestroyed() { return false; } isMinimized() { return false; } once() { return undefined; } on() { return undefined; } loadFile() { return undefined; } show() { return undefined; } focus() { return undefined; } setBackgroundColor() { return undefined; } },
    Menu: { setApplicationMenu: noop, buildFromTemplate: items => items },
    Notification: class { static isSupported() { return false; } },
    nativeTheme: { shouldUseDarkColors: false, themeSource: "system", on: noop },
    ipcMain: { handle: (name, fn) => { handlers.set(name, fn); checkReady(); } },
    dialog: { showErrorBox: (...args) => { throw new Error(args.join(" ")); }, showSaveDialog: async () => saveResult, showOpenDialog: async () => options.pick ?? { canceled: true } },
    shell: { openExternal: async () => undefined },
  };
  const stubs = [
    [require.resolve("electron"), electron],
    [require.resolve("../desktop/importers/host.cjs"), { runImport: options.runImport ?? (async () => ({ sources: [] })) }],
    [require.resolve("../desktop/relay.cjs"), { startRelay: async () => ({ on: noop, close: noop, closeAllConnections: noop }) }],
  ];
  for (const [id, exports] of stubs) {
    const stub = new Module(id);
    Object.assign(stub, { filename: id, loaded: true, exports });
    require.cache[id] = stub;
  }
  const main = require.resolve("../desktop/main.cjs");
  // unref() only lets the process exit, so each interval the simulated app starts is cleared before its ledger closes.
  const intervals = [], setIntervalBefore = global.setInterval;
  global.setInterval = (...args) => { const timer = setIntervalBefore(...args); intervals.push(timer); return timer; };
  setCleanup(() => {
    global.setInterval = setIntervalBefore;
    for (const timer of intervals) clearInterval(timer);
    events.get("will-quit")?.();
    for (const id of [main, ...stubs.map(([id]) => id)]) delete require.cache[id];
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });
  require(main);
  let timeout;
  try {
    await Promise.race([ready, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("Settings did not start.")), 2000); })]);
  } finally { clearTimeout(timeout); }
  assert.ok(created && handlers.has("harbor:export-weekly-digest"));
  const page = pathToFileURL(join(__dirname, "../desktop/index.html")).href;
  const event = { sender: webContents, senderFrame: { url: page, parent: null } };
  const call = result => {
    saveResult = result;
    return handlers.get("harbor:export-weekly-digest")(event);
  };
  call.setting = value => handlers.get("harbor:set-digest-auto")(event, value);
  call.importNow = () => handlers.get("harbor:import-now")(event);
  return call;
}

module.exports = { runCli, settingsSaver };
