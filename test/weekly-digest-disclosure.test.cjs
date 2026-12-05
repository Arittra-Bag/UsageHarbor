"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { openLedger } = require("../desktop/ledger.cjs");
const { finalizeWeeklyDigest } = require("../desktop/export.cjs");

const note = "Token counts are known subtotals and may omit unreported counts.";
const cli = join(__dirname, "../cli/usage-harbor.cjs");
function fixture(t, rows) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-disclosure-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  try {
    ledger.insert(rows.map(row => ({ source: "codex", at: new Date().toISOString(), ...row })));
  } finally { ledger.close(); }
  return dir;
}
function checkFile(text, html, input, cached, output) {
  assert.match(text, new RegExp(`Input tokens: ${input}(?:<|\\n)`));
  assert.match(text, new RegExp(`Cached tokens: ${cached}(?:<|\\n)`));
  assert.match(text, new RegExp(`Output tokens: ${output}(?:<|\\n)`));
  assert.equal(text.split(note).length - 1, 1);
  assert.doesNotMatch(text, /private|example\.test|session-secret/);
  if (html) assert.ok(text.endsWith(`<p>${note}</p></body></html>\n`));
  else assert.ok(text.endsWith(`\n\n${note}\n`));
}

test("CLI files disclose known subtotals for missing and zero counts", t => {
  const scenarios = [
    { rows: [{ input: 10, cached: 2, output: 3, knownCost: 1, model: "private@example.test", project: "/private/folder", session: "session-secret" }, { input: null, cached: null, output: null, knownCost: 2 }], totals: [10, 2, 3] },
    { rows: [{ knownCost: 2 }], totals: [0, 0, 0] },
    { rows: [{ input: 0, cached: 0, output: 0, knownCost: 0 }], totals: [0, 0, 0] },
  ];
  for (const { rows, totals } of scenarios) {
    const dir = fixture(t, rows);
    for (const html of [false, true]) {
      const args = [cli, "digest", "--week", ...(html ? ["--html"] : [])];
      const run = () => spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, NODE_NO_WARNINGS: "1" } });
      const file = join(dir, `usage-harbor-weekly-digest.${html ? "html" : "md"}`);
      const result = run();
      assert.equal(result.status, 0, result.stderr);
      const text = readFileSync(file, "utf8");
      checkFile(text, html, ...totals);
      assert.equal(run().status, 1);
      assert.equal(readFileSync(file, "utf8"), text);
    }
  }
});

test("HTML finalization fails closed for an unexpected document", () => {
  assert.throws(() => finalizeWeeklyDigest("<html>broken</html>", { html: true }), /Invalid digest HTML/);
  assert.throws(() => finalizeWeeklyDigest("broken</body></html>\n", { html: true }), /Invalid digest HTML/);
});

async function checkSettings(t, rows, totals) {
  let cleanup = () => {};
  t.after(() => cleanup());
  const dir = fixture(t, rows);
  const home = join(dir, "home");
  mkdirSync(home);
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ onboarded: true, autoPrices: false, checkUpdates: false, pricedBy: require("../package.json").version }));
  const saved = { ...process.env };
  Object.assign(process.env, { HOME: home, USERPROFILE: home, USAGE_HARBOR_HOME: dir, USAGE_HARBOR_SCAN_HOME: home });
  const handlers = new Map(), events = new Map(), paths = {};
  let saveResult = { canceled: true }, created = false;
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
  const call = () => handlers.get("harbor:export-weekly-digest")({ sender: webContents, senderFrame: { url: page, parent: null } });
  const file = join(dir, "saved.md");
  writeFileSync(file, "existing");
  saveResult = { canceled: true, filePath: file };
  assert.equal(await call(), null);
  assert.equal(readFileSync(file, "utf8"), "existing");
  for (const html of [false, true]) {
    const path = join(dir, `saved.${html ? "html" : "md"}`);
    saveResult = { canceled: false, filePath: path };
    assert.equal(await call(), path);
    checkFile(readFileSync(path, "utf8"), html, ...totals);
  }
  const exporter = require("../desktop/export.cjs");
  const original = exporter.weeklyDigest;
  const invalid = join(dir, "invalid.html");
  writeFileSync(invalid, "existing");
  saveResult = { canceled: false, filePath: invalid };
  try {
    exporter.weeklyDigest = () => "<html>broken</html>";
    await assert.rejects(call(), /Invalid digest HTML/);
    assert.equal(readFileSync(invalid, "utf8"), "existing");
  } finally { exporter.weeklyDigest = original; }
  saveResult = { canceled: false, filePath: dir };
  await assert.rejects(call());
}

test("Settings saves mixed and zero counts in both formats", t => checkSettings(t, [
  { input: 10, cached: 2, output: 3, knownCost: 1, model: "private@example.test", project: "/private/folder", session: "session-secret" },
  { knownCost: 2 }, { input: 0, cached: 0, output: 0, knownCost: 0 },
], [10, 2, 3]));

test("Settings saves entirely missing token counts in both formats", t => checkSettings(t, [{ knownCost: 2 }], [0, 0, 0]));
