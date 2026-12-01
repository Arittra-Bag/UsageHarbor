"use strict";
const { join } = require("node:path");
const { homedir } = require("node:os");
const { chmodSync, mkdirSync, readFileSync, writeFileSync, renameSync } = require("node:fs");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow, Menu, Notification, nativeTheme, ipcMain, dialog, shell } = require("electron");
const { openLedger, windowName } = require("./ledger.cjs");
const { startRelay } = require("./relay.cjs");
const { readOpenAIReport } = require("./report.cjs");
const { openSecrets } = require("./secrets.cjs");
const { createTray } = require("./tray.cjs");
const pricing = require("./pricing.cjs");
const { runImport } = require("./importers/host.cjs");

// Tests point these at a temporary profile, a free port and a fixture home folder.
if (process.env.USAGE_HARBOR_HOME) app.setPath("userData", process.env.USAGE_HARBOR_HOME);
const port = Number(process.env.USAGE_HARBOR_PORT) || 8766;
const scanHome = process.env.USAGE_HARBOR_SCAN_HOME || homedir();
const IMPORT_EVERY = 20000;
const STATE_PREFIXES = { "claude-code": "claude:", codex: "codex:", opencode: "opencode:" };
const PRICES_EVERY = 86400000;
const index = join(__dirname, "index.html");
const localPage = pathToFileURL(index).href;
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
// Linux tray icons need a desktop extension on some systems, so there closing the window quits the app.
const keepsRunning = process.platform !== "linux";
// Only installed builds register a login item, so a development run never adds Electron itself.
const loginItemSupported = (process.platform === "darwin" || process.platform === "win32") && app.isPackaged;
const DEFAULTS = { onboarded: false, openAtLogin: true, trayTitle: true, autoPrices: true, relayPaused: false,
  sources: { "claude-code": true, codex: true, opencode: true }, pricesCheckedAt: 0, codexWarnedFor: null };
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = value => dollars.format(value || 0);

let directory;
let window;
let tray;
let relay;
let relayError = null;
let ledger;
let secrets;
let settings;
let catalog;
let reportRequest;
let importRun;
let importSummary = null;
let importProgress = null;
let importError = null;
let pricesError = null;
let lastUpdate = null;
let ledgerIssue = null;
let notice;
let trayNotice;
let quitting = false;
const capped = new Set();

function readSettings() {
  try {
    const saved = JSON.parse(readFileSync(join(directory, "settings.json"), "utf8"));
    return { ...DEFAULTS, ...saved, sources: { ...DEFAULTS.sources, ...saved.sources } };
  } catch {
    // A missing or damaged settings file falls back to the defaults instead of stopping the app.
    return { ...DEFAULTS };
  }
}

function saveSettings(change) {
  settings = { ...settings, ...change };
  const file = join(directory, "settings.json");
  writeFileSync(file + ".next", JSON.stringify(settings));
  renameSync(file + ".next", file);
}

function applyLoginItem() {
  if (loginItemSupported) {
    app.setLoginItemSettings({ openAtLogin: settings.openAtLogin, args: process.platform === "win32" ? ["--hidden"] : [] });
  }
}

const openedAtLogin = () => process.argv.includes("--hidden")
  || (process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin);

function tell(title, body) {
  if (Notification.isSupported()) new Notification({ title, body }).show();
}

function notify() {
  notice ??= setTimeout(() => {
    notice = null;
    if (window && !window.isDestroyed()) window.webContents.send("harbor:changed");
  }, 1000).unref();
  trayNotice ??= setTimeout(() => {
    trayNotice = null;
    updateTray();
  }, 5000).unref();
}

function loadPrices() {
  catalog = pricing.loadCatalog();
  try {
    const saved = pricing.loadCatalog(join(directory, "prices.json"));
    if (String(saved.fetchedAt) > String(catalog.fetchedAt)) catalog = saved;
  } catch { /* No refreshed copy yet, the bundled list applies. */ }
}

// Costs are stored per call, so a price change reprices the calls of the models it touches, or all calls when
// models is null.
function usePrices(models = null) {
  ledger.setPricer(pricing.createPricer({ catalog, overrides: ledger.prices() }));
  ledger.reprice(models);
}

function changedModels(before, after) {
  const ids = new Set([...Object.keys(before.models), ...Object.keys(after.models)]);
  const changed = [...ids].filter(id => JSON.stringify(before.models[id]) !== JSON.stringify(after.models[id]));
  return changed.length > 200 ? null : changed;
}

async function refreshPrices(force) {
  if (!force && (!settings.autoPrices || Date.now() - settings.pricesCheckedAt < PRICES_EVERY)) return;
  // Recorded before the download so a failing network is not retried on every launch.
  saveSettings({ pricesCheckedAt: Date.now() });
  try {
    const fresh = await pricing.refreshCatalog(fetch);
    writeFileSync(join(directory, "prices.json.next"), JSON.stringify(fresh));
    renameSync(join(directory, "prices.json.next"), join(directory, "prices.json"));
    const before = catalog;
    loadPrices();
    usePrices(changedModels(before, catalog));
    pricesError = null;
  } catch (error) {
    pricesError = "Prices could not be updated: " + error.message;
    if (force) throw new Error(pricesError);
  } finally {
    notify();
  }
}

function importNow() {
  importRun ??= runImport({
    home: scanHome, env: process.env, platform: process.platform, state: ledger.getStates(), enabled: settings.sources,
    onBatch: batch => {
      ledger.commitImport(batch);
      if (batch.rows.length) lastUpdate = new Date().toISOString();
      notify();
    },
    onProgress: progress => { importProgress = progress; notify(); },
  }).then(summary => {
    // Only a clean read of a source proves a missing file is gone, so only then are its read positions forgotten.
    for (const source of summary.sources) {
      if (!source.disabled && source.found && !source.error && Array.isArray(source.keys)) {
        ledger.pruneStates([STATE_PREFIXES[source.id]], source.keys);
      }
    }
    // The key lists can hold thousands of paths, so they stay out of what the window is sent.
    importSummary = { ...summary, sources: summary.sources.map(({ keys, ...source }) => source) };
    importError = null;
    warnAboutLimits();
  }).catch(error => {
    importError = "Reading logs failed: " + error.message;
  }).finally(() => {
    importRun = null;
    importProgress = null;
    notify();
  });
  return importRun;
}

function warnAboutLimits() {
  const codex = ledger.report({ now: new Date(), days: 1, timeZone }).limits?.codex;
  if (!codex || codex.usedPercent < 90 || settings.codexWarnedFor === codex.resetsAt) return;
  saveSettings({ codexWarnedFor: codex.resetsAt });
  tell("Codex " + windowName(codex.windowMinutes) + " limit at " + Math.round(codex.usedPercent) + "%",
    "Your Codex plan limit resets " + new Date(codex.resetsAt).toLocaleString() + ".");
}

function updateTray() {
  if (!tray) return;
  const today = ledger.report({ now: new Date(), days: 1, timeZone });
  tray.update({ today: today.totals.cost, tools: today.tools, limits: today.limits,
    relay: { running: Boolean(relay), paused: settings.relayPaused }, showTitle: settings.trayTitle });
}

function showWindow() {
  if (window && !window.isDestroyed()) {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    return;
  }
  window = new BrowserWindow({
    width: 1240, height: 860, minWidth: 410, minHeight: 530, show: false, title: "Usage Harbor",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#111714" : "#F5F3EE",
    ...(process.platform === "linux" && { icon: join(__dirname, "usage-harbor.png") }),
    webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  window.once("ready-to-show", () => window.show());
  window.on("close", event => {
    if (keepsRunning && !quitting) {
      event.preventDefault();
      window.hide();
    }
  });
  window.on("focus", () => { importNow(); });
  window.loadFile(index);
}

function handler(name, fn) {
  ipcMain.handle("harbor:" + name, async (event, ...args) => {
    // The window routes with #overview and the like, so the hash is not part of the check.
    if (!window || event.sender !== window.webContents || event.senderFrame?.url.split("#")[0] !== localPage
        || event.senderFrame.parent) throw new Error("Invalid desktop caller.");
    return fn(...args);
  });
}

// Files, folders and errors come from the last read. Call counts come from the ledger, which keeps every call.
function sourcesView() {
  const found = new Map((importSummary?.sources ?? []).map(source => [source.id, source]));
  const stored = new Map(ledger.sources().map(source => [source.source, source]));
  return [["claude-code", "Claude Code"], ["codex", "Codex"], ["opencode", "OpenCode"]].map(([id, name]) => ({
    id, name, enabled: settings.sources[id] !== false, reading: !importSummary, ...found.get(id),
    rows: stored.get(id)?.rows ?? 0, lastAt: stored.get(id)?.lastAt ?? null,
  }));
}

function state(range) {
  const days = [1, 7, 30, 90].includes(range) ? range : 30;
  const report = ledger.report({ now: new Date(), days, timeZone });
  return {
    ...report,
    version: require("../package.json").version,
    firstRun: !settings.onboarded,
    range: days,
    updatedAt: lastUpdate,
    sources: sourcesView(),
    importing: importProgress,
    relay: {
      recent: ledger.recent(50), running: Boolean(relay), port, paused: settings.relayPaused, error: relayError,
      baseUrls: { openai: `http://127.0.0.1:${port}/v1`, anthropic: `http://127.0.0.1:${port}/anthropic` },
    },
    prices: {
      ...report.prices, source: "LiteLLM", updatedAt: catalog.fetchedAt, models: Object.keys(catalog.models).length,
      autoUpdate: settings.autoPrices, error: pricesError,
    },
    settings: {
      openAtLogin: settings.openAtLogin, trayTitle: settings.trayTitle, autoPrices: settings.autoPrices,
      relayPaused: settings.relayPaused, sources: settings.sources, adminKeySaved: secrets.status(), loginItemSupported,
    },
    issue: ledgerIssue || importError,
  };
}

function setSetting(name, value) {
  if (typeof value !== "boolean") throw new Error("Unknown setting.");
  if (name.startsWith("source:")) {
    const id = name.slice(7);
    if (!(id in DEFAULTS.sources)) throw new Error("Unknown source.");
    saveSettings({ sources: { ...settings.sources, [id]: value } });
    if (value) importNow();
  } else if (["openAtLogin", "trayTitle", "autoPrices", "relayPaused"].includes(name)) {
    saveSettings({ [name]: value });
    if (name === "openAtLogin" && settings.onboarded) applyLoginItem();
    if (name === "autoPrices" && value) void refreshPrices(false);
    if (name === "relayPaused") capped.clear();
  } else {
    throw new Error("Unknown setting.");
  }
  notify();
  updateTray();
}

async function initialize() {
  directory = app.getPath("userData");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(directory, 0o700);
  settings = readSettings();
  secrets = openSecrets(join(directory, "secrets.json"));
  ledger = openLedger(join(directory, "usage.sqlite"));
  loadPrices();
  // An upgraded 1.0.3 ledger has calls without a stored cost, so price them all once.
  usePrices(ledger.needsReprice() ? null : []);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
    { role: "editMenu" }, { role: "windowMenu" },
  ]));
  try {
    relay = await startRelay({
      port,
      onRecord: row => {
        ledger.insert([row]);
        lastUpdate = new Date().toISOString();
        notify();
      },
      allow: client => {
        if (settings.relayPaused) return "Usage Harbor has paused all API calls. Turn the relay back on from its menu.";
        const budget = ledger.budget(client);
        if (!budget || budget.spent < budget.cap) { capped.delete(client); return null; }
        const message = `Usage Harbor stopped "${client}": ${money(budget.spent)} of its ${money(budget.cap)} daily limit was spent in the last 24 hours. Raise the limit in Usage Harbor or wait for older calls to age out.`;
        // Tell the person once per breach, not on every refused retry.
        if (!capped.has(client)) {
          capped.add(client);
          tell(`Usage Harbor stopped ${client}`, message);
          notify();
        }
        return message;
      },
    });
    relay.on("recordError", () => {
      ledgerIssue = "The app could not save recent usage. Check free disk space and permissions.";
      notify();
    });
  } catch (error) {
    relayError = error.code === "EADDRINUSE"
      ? `Another program is using port ${port}, so the relay is off. Logs are still read. Close that program and reopen Usage Harbor to use the relay.`
      : "The relay could not start. Logs are still read.";
  }

  handler("state", state);
  handler("set-cap", (client, value) => { ledger.setCap(client, value); notify(); });
  handler("set-plan", (provider, monthly) => { ledger.setPlan(provider, monthly); notify(); });
  handler("save-price", (model, input, cached, output) => {
    ledger.savePrice(model, input, cached, output);
    usePrices([model]);
    notify();
  });
  handler("set-setting", setSetting);
  handler("save-admin-key", value => {
    if (reportRequest) throw new Error("Wait for the current report to finish.");
    secrets.saveAdminKey(value);
    ledger.clearReport();
    notify();
  });
  handler("read-report", project => {
    reportRequest ??= readOpenAIReport({ key: secrets.adminKey(), project })
      .then(report => { ledger.saveReport({ ...report, project: project || null }); notify(); })
      .finally(() => { reportRequest = null; });
    return reportRequest;
  });
  handler("import-now", () => importNow().then(() => undefined));
  handler("update-prices", () => refreshPrices(true));
  handler("finish-onboarding", () => {
    saveSettings({ onboarded: true });
    notify();
    applyLoginItem();
  });
  handler("export-csv", async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      defaultPath: join(app.getPath("downloads"), "usage-harbor.csv"), filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    if (canceled || !filePath) return null;
    ledger.exportCsv(filePath);
    return filePath;
  });
  handler("show-data-folder", () => shell.openPath(directory).then(() => undefined));

  if (keepsRunning) {
    try {
      tray = createTray({
        open: showWindow,
        toggleRelay: () => setSetting("relayPaused", !settings.relayPaused),
        importNow,
        quit: () => app.quit(),
      });
      updateTray();
    } catch { /* The app still works from its window without a tray icon. */ }
  }
  if (!settings.onboarded || !openedAtLogin()) showWindow();
  importNow();
  setInterval(importNow, IMPORT_EVERY).unref();
  // refreshPrices records its own failures, so these runs need no handler.
  void refreshPrices(false);
  setInterval(() => void refreshPrices(false), 3600000).unref();
  setInterval(updateTray, 60000).unref();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", showWindow);
  app.on("activate", showWindow);
  app.whenReady().then(initialize).catch(() => {
    dialog.showErrorBox("Usage Harbor could not start", "Check access to the app data folder and reopen Usage Harbor.");
    app.quit();
  });
  app.on("before-quit", () => { quitting = true; });
  app.on("window-all-closed", () => { if (!keepsRunning) app.quit(); });
  app.on("will-quit", () => {
    relay?.close();
    relay?.closeAllConnections();
    tray?.destroy();
  });
}
