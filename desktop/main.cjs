"use strict";
const { join, dirname } = require("node:path");
const { homedir } = require("node:os");
const { randomUUID } = require("node:crypto");
const { chmodSync, existsSync, mkdirSync, readFileSync, statSync, watch, writeFileSync, renameSync } = require("node:fs");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow, Menu, Notification, nativeTheme, ipcMain, dialog, shell } = require("electron");
const { openLedger } = require("./ledger.cjs");
const { startRelay } = require("./relay.cjs");
const { readOpenAIReport } = require("./report.cjs");
const { openSecrets } = require("./secrets.cjs");
const { createTray } = require("./tray.cjs");
const statusline = require("./statusline.cjs");
const { alertsToSend, isNewer } = require("./alerts.cjs");
const pricing = require("./pricing.cjs");
const { runImport } = require("./importers/host.cjs");

// Tests point these at a temporary profile, a free port and a fixture home folder.
if (process.env.USAGE_HARBOR_HOME) app.setPath("userData", process.env.USAGE_HARBOR_HOME);
const port = Number(process.env.USAGE_HARBOR_PORT) || 8766;
const scanHome = process.env.USAGE_HARBOR_SCAN_HOME || homedir();
const version = require("../package.json").version;
// Changed files are read every 20 seconds, and everything every 10 minutes catches what a watcher missed.
const QUICK_EVERY = 20000;
const FULL_EVERY = 600000;
const PRICES_EVERY = 86400000;
const UPDATES_EVERY = 86400000;
const RELEASES = "https://github.com/Arittra-Bag/UsageHarbor/releases/";
const { SOURCES: SOURCE_LIST } = require("./sources.cjs");
const SOURCES = SOURCE_LIST.map(({ id, name }) => [id, name]);
// Sources whose history lives in a folder the person can point to a second time, for a second account.
const FOLDER_SOURCES = new Set(SOURCE_LIST.filter(source => source.folders).map(source => source.id));
// Each source's read position keys start with its prefix, so a clean read can forget them even when it saw no files.
const STATE_PREFIXES = Object.fromEntries(SOURCE_LIST.map(({ id, prefix }) => [id, prefix]));
const LIMIT_LABELS = [["claude", "Claude"], ["codex", "Codex"], ["copilot", "Copilot"]];
const index = join(__dirname, "index.html");
const localPage = pathToFileURL(index).href;
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
// Linux tray icons need a desktop extension on some systems, so there closing the window quits the app.
const keepsRunning = process.platform !== "linux";
// Recursive watching on Linux sets one inotify watch per folder and file, which can use up the user's limit for
// every other tool, so Linux keeps the plain full read every 20 seconds.
const canWatch = process.platform !== "linux";
// Only installed builds register a login item, so a development run never adds Electron itself.
const loginItemSupported = (process.platform === "darwin" || process.platform === "win32") && app.isPackaged;
const DEFAULTS = { onboarded: false, openAtLogin: true, trayTitle: true, autoPrices: true, relayPaused: false,
  sources: Object.fromEntries(SOURCES.map(([id]) => [id, true])), pricesCheckedAt: 0, alertThresholds: [80, 95],
  alerted: {}, extraFolders: [], checkUpdates: true, updatesCheckedAt: 0, latestRelease: null, theme: "system" };
const THEMES = ["system", "light", "dark"];
const background = () => nativeTheme.shouldUseDarkColors ? "#111714" : "#F5F3EE";
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = value => dollars.format(value || 0);
const when = new Intl.DateTimeFormat(undefined, { weekday: "long", hour: "2-digit", minute: "2-digit" });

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
let importFull = false;
let fullAfter = null;
let importSummary = null;
let importProgress = null;
let importError = null;
let lastFullImport = 0;
let pricesError = null;
let lastUpdate = null;
let ledgerIssue = null;
let notice;
let summaryNotice;
let statuslineSeen = null;
let statuslineNote = null;
let storedSources = { at: 0, rows: [] };
const capped = new Set();
const watchers = new Map();
const changed = new Set();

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
  summaryNotice ??= setTimeout(() => {
    summaryNotice = null;
    refreshSummary();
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
  const changedIds = [...ids].filter(id => JSON.stringify(before.models[id]) !== JSON.stringify(after.models[id]));
  return changedIds.length > 200 ? null : changedIds;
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

// Only tells the person and opens the release page. Nothing is downloaded or run by the app.
async function checkForUpdate() {
  if (!settings.checkUpdates || Date.now() - settings.updatesCheckedAt < UPDATES_EVERY) return;
  saveSettings({ updatesCheckedAt: Date.now() });
  try {
    const response = await fetch("https://api.github.com/repos/Arittra-Bag/UsageHarbor/releases/latest", {
      headers: { accept: "application/vnd.github+json", "user-agent": "UsageHarbor" }, signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return;
    const release = await response.json();
    // Turning checks off while this waited clears the notice, which this answer must not bring back.
    if (!settings.checkUpdates) return;
    const latest = String(release.tag_name || "").replace(/^v/, "");
    const url = String(release.html_url || "");
    saveSettings({ latestRelease: isNewer(latest, version) && url.startsWith(RELEASES) ? { version: latest, url } : null });
    notify();
  } catch { /* Offline or rate limited. The next daily check tries again. */ }
}

// Watching each folder means a quiet app reads nothing, instead of checking thousands of files every 20 seconds.
function watchRoots(summary) {
  if (!canWatch) return;
  const roots = new Set(summary.sources.flatMap(source => (!source.disabled && source.found ? source.roots ?? [] : [])));
  for (const [root, watcher] of watchers) {
    if (!roots.has(root)) { watcher.close(); watchers.delete(root); }
  }
  for (const root of roots) {
    if (watchers.has(root)) continue;
    try {
      const file = statSync(root).isFile();
      const folder = file ? dirname(root) : root;
      const watcher = watch(folder, { recursive: !file, persistent: false }, (_event, name) => {
        // A database file changes through its -wal and -shm companions, which still mean the database changed.
        if (name) changed.add(file ? root : join(folder, String(name)));
      });
      watcher.on("error", () => { watcher.close(); watchers.delete(root); });
      watchers.set(root, watcher);
    } catch { /* The full read every 10 minutes still picks changes up. */ }
  }
}

function runImporter(only) {
  const full = !only;
  importFull = full;
  importRun = runImport({
    home: scanHome, env: process.env, platform: process.platform, state: ledger.getStates(), enabled: settings.sources,
    extraRoots: settings.extraFolders.filter(folder => settings.sources[folder.source] !== false)
      .map(({ source, path, label }) => ({ source, path, label })),
    ...(only && { only }),
    onBatch: batch => {
      ledger.commitImport(batch);
      if (batch.rows.length) lastUpdate = new Date().toISOString();
      notify();
    },
    onProgress: progress => { if (full) { importProgress = progress; notify(); } },
  }).then(summary => {
    if (!full) return;
    lastFullImport = Date.now();
    // Only a clean read of a source proves a missing file is gone, so only then are its read positions forgotten.
    for (const source of summary.sources) {
      const prefix = STATE_PREFIXES[source.id];
      if (prefix && !source.disabled && source.found && !source.error && Array.isArray(source.keys)) ledger.pruneStates([prefix], source.keys);
    }
    // The key lists can hold thousands of paths, so they stay out of what the window is sent.
    importSummary = { ...summary, sources: summary.sources.map(({ keys, ...source }) => source) };
    importError = null;
    watchRoots(summary);
  }).catch(error => {
    importError = "Reading logs failed: " + error.message;
  }).finally(() => {
    importRun = null;
    importProgress = null;
    // Counts taken during a read are stale once it ends.
    storedSources.at = 0;
    checkAlerts();
    notify();
  });
  return importRun;
}

// A full read asked for during a quick one runs right after it, instead of being answered by the quick one.
function importNow() {
  if (!importRun) return runImporter();
  if (importFull) return importRun;
  fullAfter ??= importRun.then(() => {
    fullAfter = null;
    return importNow();
  });
  return fullAfter;
}

function importChanged() {
  readStatusline();
  if (!canWatch) {
    if (!importRun) void importNow();
    return;
  }
  if (importRun || !changed.size) return;
  const only = [...changed];
  changed.clear();
  runImporter(only);
}

function claudeDir() {
  const dirs = (process.env.CLAUDE_CONFIG_DIR || "").split(",").map(dir => dir.trim()).filter(Boolean);
  return dirs[0] || join(scanHome, ".claude");
}

// The statusline script saves what Claude Code reports, so the real limit numbers need no token or network call.
function readStatusline() {
  let latest;
  try { latest = statusline.readLatest(directory); } catch { return; }
  if (!latest) return;
  const key = JSON.stringify(latest);
  if (key === statuslineSeen) return;
  statuslineSeen = key;
  statuslineNote = latest.hasRateLimits === false && latest.costUsd > 0
    ? "Your latest Claude Code session reported no plan limits, so it may be billed to an API key. Check whether ANTHROPIC_API_KEY is set where you start Claude Code."
    : null;
  if (latest.windows?.length) {
    ledger.setLimit("claude", latest);
    checkAlerts();
  }
  notify();
}

function statuslineView() {
  try {
    const current = statusline.status({ claudeDir: claudeDir(), dataDir: directory });
    let lastSeenAt = null;
    try { lastSeenAt = statSync(join(directory, "statusline", "latest.json")).mtime.toISOString(); } catch { /* Not seen yet. */ }
    // lastSeenAt is when Claude Code last ran. Sessions billed to an API key share no limits, so the last reading that
    // carried limits has its own time.
    return { available: existsSync(claudeDir()), installed: current.installed, previous: current.previous ?? null,
      lastSeenAt, limitsSeenAt: ledger.limitAt("claude"), error: current.error ?? null, note: statuslineNote };
  } catch (error) {
    return { available: false, installed: false, previous: null, lastSeenAt: null, limitsSeenAt: null, error: error.message, note: null };
  }
}

function checkAlerts() {
  const { send, alerted } = alertsToSend(ledger.limits(new Date()), settings.alertThresholds, settings.alerted, LIMIT_LABELS);
  for (const { label, window: limit } of send) {
    tell(`${label} ${limit.name} limit at ${Math.round(limit.usedPercent)}%`, limit.runOutAt
      ? `At this pace it runs out ${when.format(new Date(limit.runOutAt))}, before it resets ${when.format(new Date(limit.resetsAt))}.`
      : `It resets ${when.format(new Date(limit.resetsAt))}.`);
  }
  if (JSON.stringify(alerted) !== JSON.stringify(settings.alerted)) saveSettings({ alerted });
}

// Today's line for the menu bar and the statusline script.
function refreshSummary() {
  const today = ledger.report({ now: new Date(), days: 1, timeZone });
  if (tray) {
    tray.update({ today: today.totals.cost, tools: today.tools, limits: today.limits,
      relay: { running: Boolean(relay), paused: settings.relayPaused }, showTitle: settings.trayTitle });
  }
  const parts = [`Today ${money(today.totals.cost)}`];
  for (const [source, label] of LIMIT_LABELS) {
    const limit = today.limits?.[source];
    if (limit?.kind === "actual" && limit.usedPercent != null) parts.push(`${label} ${limit.name} ${Math.round(limit.usedPercent)}%`);
  }
  try { statusline.writeLine(directory, parts.join(" · ")); } catch { /* The script falls back to its own numbers. */ }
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
    // titleBarOverlay hands the traffic light area to CSS as env(titlebar-area-*). Vibrancy needs no backgroundColor, so the page stays clear.
    ...(process.platform === "darwin" && { titleBarStyle: "hiddenInset", titleBarOverlay: true }),
    ...(process.platform === "darwin" && !nativeTheme.prefersReducedTransparency ? { vibrancy: "sidebar" } : { backgroundColor: background() }),
    ...(process.platform === "win32" && { backgroundMaterial: "mica" }),
    ...(process.platform === "linux" && { icon: join(__dirname, "usage-harbor.png") }),
    webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  window.once("ready-to-show", () => window.show());
  window.on("focus", () => {
    importChanged();
    if (Date.now() - lastFullImport > 120000) void importNow();
  });
  window.loadFile(index);
}

function handler(name, fn) {
  ipcMain.handle("harbor:" + name, async (event, ...args) => {
    // The window routes with #overview and the like, so the hash is not part of the check.
    if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame?.url.split("#")[0] !== localPage
        || event.senderFrame.parent) throw new Error("Invalid desktop caller.");
    return fn(...args);
  });
}

// Files, folders and errors come from the last full read. Call counts come from the ledger, which keeps every call.
// Counting means a pass over every call, so the counts are reused for 10 seconds.
function sourcesView() {
  if (Date.now() - storedSources.at > 10000) storedSources = { at: Date.now(), rows: ledger.sources() };
  const count = (id, account) => storedSources.rows.find(row => row.source === id && (row.account ?? null) === account);
  const found = new Map((importSummary?.sources ?? []).map(source => [source.id, source]));
  const defaults = SOURCES.map(([id, name]) => ({
    id, name, enabled: settings.sources[id] !== false, reading: !importSummary, ...found.get(id),
    rows: count(id, null)?.rows ?? 0, lastAt: count(id, null)?.lastAt ?? null,
  }));
  // One entry per extra folder, so the window can show what each second account holds.
  const extras = settings.extraFolders.map(folder => ({
    id: folder.source, name: SOURCES.find(([id]) => id === folder.source)?.[1] ?? folder.source, account: folder.label,
    folderId: folder.id, path: folder.path, enabled: settings.sources[folder.source] !== false, found: existsSync(folder.path),
    rows: count(folder.source, folder.label)?.rows ?? 0, lastAt: count(folder.source, folder.label)?.lastAt ?? null,
  }));
  return [...defaults, ...extras];
}

function state(range) {
  const days = [1, 7, 30, 90].includes(range) ? range : 30;
  const report = ledger.report({ now: new Date(), days, timeZone });
  return {
    ...report,
    version,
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
    statusline: statuslineView(),
    update: settings.latestRelease && isNewer(settings.latestRelease.version, version) ? settings.latestRelease : null,
    settings: {
      openAtLogin: settings.openAtLogin, trayTitle: settings.trayTitle, autoPrices: settings.autoPrices,
      relayPaused: settings.relayPaused, sources: settings.sources, adminKeySaved: secrets.status(), loginItemSupported,
      alertThresholds: settings.alertThresholds, extraFolders: settings.extraFolders, checkUpdates: settings.checkUpdates,
      theme: settings.theme,
    },
    issue: ledgerIssue || importError,
  };
}

function setSetting(name, value) {
  if (name === "theme") {
    if (!THEMES.includes(value)) throw new Error("Unknown theme.");
    saveSettings({ theme: value });
    nativeTheme.themeSource = value;
    return notify();
  }
  if (typeof value !== "boolean") throw new Error("Unknown setting.");
  if (name.startsWith("source:")) {
    const id = name.slice(7);
    if (!(id in DEFAULTS.sources)) throw new Error("Unknown source.");
    saveSettings({ sources: { ...settings.sources, [id]: value } });
    if (value) void importNow();
  } else if (["openAtLogin", "trayTitle", "autoPrices", "relayPaused", "checkUpdates"].includes(name)) {
    saveSettings({ [name]: value });
    if (name === "openAtLogin" && settings.onboarded) applyLoginItem();
    if (name === "autoPrices" && value) void refreshPrices(false);
    if (name === "checkUpdates") saveSettings(value ? { updatesCheckedAt: 0 } : { latestRelease: null });
    if (name === "checkUpdates" && value) void checkForUpdate();
    if (name === "relayPaused") capped.clear();
  } else {
    throw new Error("Unknown setting.");
  }
  notify();
  refreshSummary();
}

async function initialize() {
  directory = app.getPath("userData");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(directory, 0o700);
  settings = readSettings();
  // Set before the first window so its first frame already has the chosen theme.
  nativeTheme.themeSource = THEMES.includes(settings.theme) ? settings.theme : "system";
  // The macOS glass sidebar needs a clear window: a solid background would cover it until the next restart.
  const glass = process.platform === "darwin" && !nativeTheme.prefersReducedTransparency;
  nativeTheme.on("updated", () => { if (!glass && window && !window.isDestroyed()) window.setBackgroundColor(background()); });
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
  // The person asked for this in the window: it changes Claude Code's own settings, with a backup and an undo.
  handler("set-statusline", on => {
    if (typeof on !== "boolean") throw new Error("Unknown statusline choice.");
    const options = { claudeDir: claudeDir(), dataDir: directory, platform: process.platform };
    const result = on ? statusline.install(options) : statusline.uninstall(options);
    refreshSummary();
    notify();
    // The module reports a refused change instead of throwing, so the window must not show it as done.
    if (result.error) throw new Error(result.error);
    return result;
  });
  handler("add-folder", async (source, label) => {
    if (!FOLDER_SOURCES.has(source)) throw new Error("This source does not take extra folders.");
    const name = typeof label === "string" ? label.trim() : "";
    if (!name || name.length > 40) throw new Error("Give the folder a short name, up to 40 characters.");
    // The name is the account its calls are grouped under, so two folders of one tool cannot share it.
    if (settings.extraFolders.some(folder => folder.source === source && folder.label.toLowerCase() === name.toLowerCase())) {
      throw new Error("Another folder for this tool already has that name.");
    }
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      title: "Choose the folder", properties: ["openDirectory", "showHiddenFiles"],
    });
    if (canceled || !filePaths?.[0]) return null;
    if (settings.extraFolders.some(folder => folder.source === source && folder.path === filePaths[0])) {
      throw new Error("That folder is already added.");
    }
    const folder = { id: randomUUID(), source, path: filePaths[0], label: name };
    saveSettings({ extraFolders: [...settings.extraFolders, folder] });
    void importNow();
    notify();
    return folder;
  });
  handler("remove-folder", id => {
    saveSettings({ extraFolders: settings.extraFolders.filter(folder => folder.id !== id) });
    notify();
  });
  handler("set-thresholds", levels => {
    if (!Array.isArray(levels) || levels.length > 6 || !levels.every(level => Number.isInteger(level) && level >= 1 && level <= 100)) {
      throw new Error("Choose alert levels between 1% and 100%.");
    }
    saveSettings({ alertThresholds: [...new Set(levels)].sort((a, b) => a - b) });
    notify();
  });
  handler("open-release", () => {
    const url = settings.latestRelease?.url;
    if (typeof url === "string" && url.startsWith(RELEASES)) return shell.openExternal(url);
    throw new Error("No newer version is known.");
  });

  if (keepsRunning) {
    try {
      tray = createTray({
        open: showWindow,
        toggleRelay: () => setSetting("relayPaused", !settings.relayPaused),
        importNow,
        quit: () => app.quit(),
      });
    } catch { /* The app still works from its window without a tray icon. */ }
  }
  refreshSummary();
  if (!settings.onboarded || !openedAtLogin()) showWindow();
  void importNow();
  setInterval(importChanged, QUICK_EVERY).unref();
  setInterval(() => void importNow(), FULL_EVERY).unref();
  // refreshPrices and checkForUpdate record their own failures, so these runs need no handler.
  void refreshPrices(false);
  setInterval(() => void refreshPrices(false), 3600000).unref();
  void checkForUpdate();
  setInterval(() => void checkForUpdate(), 3600000).unref();
  setInterval(refreshSummary, 60000).unref();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", showWindow);
  app.on("activate", showWindow);
  app.whenReady().then(initialize).catch(() => {
    dialog.showErrorBox("Usage Harbor could not start", "Check access to the app data folder and reopen Usage Harbor.");
    app.quit();
  });
  // Closing destroys the window to free its renderer. The tray keeps the app running and showWindow builds a new one.
  app.on("window-all-closed", () => { if (!keepsRunning) app.quit(); });
  app.on("will-quit", () => {
    for (const watcher of watchers.values()) watcher.close();
    relay?.close();
    relay?.closeAllConnections();
    tray?.destroy();
  });
}
