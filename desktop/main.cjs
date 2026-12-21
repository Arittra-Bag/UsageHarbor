"use strict";
const { join, dirname, resolve, delimiter } = require("node:path");
const { homedir, hostname, tmpdir, networkInterfaces } = require("node:os");
const { randomUUID, createHash } = require("node:crypto");
const { accessSync, chmodSync, constants: fsConstants, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, watch, writeFileSync, renameSync } = require("node:fs");
const { mkdtemp, rm } = require("node:fs/promises");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow, Menu, Notification, nativeTheme, ipcMain, dialog, shell, powerMonitor } = require("electron");
const { openLedger, RANGES } = require("./ledger.cjs");
const { createLedgerSnapshots } = require("./ledger-snapshot.cjs");
const { startRelay } = require("./relay.cjs");
const { readOpenAIReport } = require("./report.cjs");
const { openSecrets } = require("./secrets.cjs");
const { createTray } = require("./tray.cjs");
const providerStatus = require("./provider-status.cjs");
const statusline = require("./statusline.cjs");
const { alertsToSend, alertTitle, alertTimeFormatter, alertBody, limitName, isNewer, installerFor, sumsFor } = require("./alerts.cjs");
const updater = require("./updater.cjs");
const pricing = require("./pricing.cjs");
const { runImport } = require("./importers/host.cjs");
const { findHomes, dataDir, readClaudeAccount } = require("./accounts.cjs");
const { readClaudeCache, readClaudeAppHistory } = require("./claude-cache.cjs");
const { checkCodex } = require("./codex-check.cjs");
const { codexCheckInterval, codexCheckDelay, codexLatestStart } = require("./codex-check-schedule.cjs");
const switcher = require("./switch.cjs");
const planner = require("./planner.cjs");
const { estimate, usualTool } = require("./estimate.cjs");
const { runCheck } = require("./preflight.cjs");
const { forecast, startingStages } = require("./workload.cjs");
const { logAdvice } = require("./advice.cjs");
const { SOURCES: ROLE_PAGES } = require("./roles.cjs");
const remote = require("./remote.cjs");
const { serverAlertRows } = require("./importers/server-limits.cjs");
const { withLoginNameHelp } = require("./connection-help.cjs");
const { autoSyncMinutes, createServerSyncSchedule, serverSyncPace, validServerSyncPace } = require("./server-sync-schedule.cjs");
const exporter = require("./export.cjs");
const sync = require("./sync.cjs");
const { saveWeeklyDigest } = require("./weekly-digest.cjs");
const phone = require("./phone.cjs");
const query = require("./query.cjs");
const { createErrorLog } = require("./error-log.cjs");

// Tests point these at a temporary profile, a free port and a fixture home folder.
if (process.env.USAGE_HARBOR_HOME) app.setPath("userData", process.env.USAGE_HARBOR_HOME);
const port = Number(process.env.USAGE_HARBOR_PORT) || 8766;
const scanHome = process.env.USAGE_HARBOR_SCAN_HOME || homedir();
const { version, homepage } = require("../package.json");
// Changed files are read every 20 seconds, and everything every 10 minutes catches what a watcher missed.
const QUICK_EVERY = 20000;
const FULL_EVERY = 600000;
const PRICES_EVERY = 86400000;
const UPDATES_EVERY = 3600000;
// A launch, a wake from sleep and a return to the window check sooner, so a new release shows up soon after.
const UPDATES_SOON = 600000;
const CLAUDE_LIMITS_EVERY = 300000;
const { PLAN_DAYS } = planner;
const RELEASES = `${require("../package.json").homepage}/releases/`;
// The fit survey is a GitHub issue form. The app only opens it in the browser and sends nothing itself.
const SURVEY = "https://github.com/Arittra-Bag/UsageHarbor/issues/new?template=fit-survey.yml";
const SURVEY_AFTER = 7 * 86400000;
const { SOURCES: SOURCE_LIST } = require("./sources.cjs");
const SOURCES = SOURCE_LIST.map(({ id, name }) => [id, name]);
// Sources whose history lives in a folder the person can point to a second time, for a second account.
const FOLDER_SOURCES = new Set(SOURCE_LIST.filter(source => source.folders).map(source => source.id));
// Each source's read position keys start with its prefix, so a clean read can forget them even when it saw no files.
const STATE_PREFIXES = Object.fromEntries(SOURCE_LIST.map(({ id, prefix }) => [id, prefix]));
// The source whose extra folders are a second home of each kind of account.
const HOME_SOURCES = { claude: "claude-code", codex: "codex", gemini: "gemini" };
const LIMIT_LABELS = [["claude", "Claude"], ["codex", "Codex"], ["copilot", "Copilot"]];
const spendWarning = require("./spend-guard.cjs");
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
const DEFAULTS = { codexCheckEvery: "auto", serverSyncEvery: "auto",
  onboarded: false, openAtLogin: true, trayTitle: true, trayTitleMode: null, autoPrices: true, relayPaused: false,
  sources: Object.fromEntries(SOURCES.map(([id]) => [id, true])), pricesCheckedAt: 0, alertThresholds: [80, 95],
  alerted: {}, runOutWarning: "auto", runOutAlerted: {}, extraFolders: [], checkUpdates: true, updatesCheckedAt: 0, latestRelease: null, notifiedRelease: null, theme: "system",
  codexCheck: false, firstRunAt: 0, surveyDismissed: false, whatsNewSeen: null, limitsByFolder: false, servers: [], copiedSessions: {},
  pricedBy: null, syncFolder: null, deviceId: null, digestAuto: false, digestFolder: null, compareModels: [], adviceLevel: "balanced", providerStatus: false, statusNext: {} };
const THEMES = ["system", "light", "dark"];
const RUN_OUT_WARNINGS = ["off", "auto", "early"];
const ADVICE_LEVELS = ["off", "fewer", "balanced", "more"];
const TRAY_MODES = ["cost", "limit", "both", "off"];
const background = () => nativeTheme.shouldUseDarkColors ? "#111714" : "#F5F3EE";
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = value => dollars.format(value || 0);
const when = alertTimeFormatter();

let directory;
let window;
let tray;
let relay;
let phoneView = null;
let phoneChanging = false;
let relayError = null;
let ledger;
let ledgerSnapshots;
let secrets;
let settings;
// The app's own errors, kept on this computer for bug reports. See desktop/error-log.cjs.
const errorLog = createErrorLog({ directory: () => app.getPath("userData"), version, servers: () => settings?.servers ?? [] });
let catalog;
let reportRequest;
let importRun;
let fullAfter = null;
let importSummary = null;
let importProgress = null;
let importError = null;
let lastFullImport = 0;
// True while the running read is a full one, so a focus does not queue a second full read behind it.
let fullRunning = false;
let pricesError = null;
let lastUpdate = null;
let ledgerIssue = null;
let notice;
// Electron can drop a notification nothing holds, and then its click never arrives.
let updateNote = null;
// Update and restart: its step while it runs, and why the last try failed.
let updating = null;
let updateError = null;
let summaryNotice;
let statuslineSeen = null;
let statuslineNote = null;
let homes = [];
// Why a Claude folder's warning could not be repaired at start, shown beside it until the person acts on it.
const warningRepairErrors = new Map();
let codexRun = null;
const extraCodexRuns = new Map();
const extraCodexStatus = new Map();
const extraCodexStartedAt = new Map();
const codexSeatStartedAt = new Map();
let codexTimer = null;
// Aborted when the app quits, so a Codex check still waiting is told to stop its child.
const quitting = new AbortController();
let codexCheck = { lastAt: null, error: null };
let codexCheckStartedAt = null;
// Home folder to its seat: the raw id for the next limit reading and the ledger's hash of it. Kept in memory only.
const homeSeats = new Map();
// The last Suggestions answer and what it was worked out from.
let suggestionsKept = null;
let syncStatus = null;
let digestError = null;
let pendingDigest = null;
let statusReadings = {};
const statusRunning = new Set();
const capped = new Set();
let serverSync;
const watchers = new Map();
const changed = new Set();

async function refreshProviderStatus() {
  if (!settings.providerStatus) return;
  for (const [key, endpoint] of Object.entries(providerStatus.ENDPOINTS)) {
    const now = Date.now();
    if (statusRunning.has(key) || now < (settings.statusNext?.[key] || 0)) continue;
    statusRunning.add(key);
    saveSettings({ statusNext: { ...settings.statusNext, [key]: now + providerStatus.EVERY } });
    void providerStatus.check(endpoint.url, endpoint.component).then(result => {
      if (result.retryAt) {
        saveSettings({ statusNext: { ...settings.statusNext, [key]: result.retryAt } });
        delete statusReadings[key];
      }
      if (settings.providerStatus && Object.hasOwn(result, "incident")) statusReadings = { ...statusReadings, [key]: result.incident };
    }).catch(() => {
      delete statusReadings[key];
    }).finally(() => { statusRunning.delete(key); notify(); });
  }
}

function readSettings() {
  try {
    const saved = JSON.parse(readFileSync(join(directory, "settings.json"), "utf8"));
    if (!["auto", "15min", "hour"].includes(saved.codexCheckEvery)) saved.codexCheckEvery = "auto";
    // A server entry is used only when its host passes the check and its folder name is the one made from that host.
    const servers = (Array.isArray(saved.servers) ? saved.servers : []).filter(server => {
      try { return server.id === remote.hostId(remote.checkHost(server.host)) && (server.key === undefined || typeof server.key === "string"); } catch { return false; }
    });
    const runOutWarning = RUN_OUT_WARNINGS.includes(saved.runOutWarning) ? saved.runOutWarning
      : saved.runOutWarning === undefined && saved.runOutAlert === false ? "off" : "auto";
    delete saved.runOutAlert;
    const themes = typeof THEMES !== "undefined" ? THEMES : ["system", "light", "dark"];
    const trayModes = typeof TRAY_MODES !== "undefined" ? TRAY_MODES : ["cost", "limit", "both", "off"];
    const thresholds = saved.alertThresholds;
    const validThresholds = Array.isArray(thresholds) && thresholds.length <= 6
      && thresholds.every((level, index) => Number.isInteger(level) && level >= 1 && level <= 100 && (index === 0 || level > thresholds[index - 1]));
    const alertThresholds = validThresholds ? [...thresholds] : [...(DEFAULTS.alertThresholds ?? [80, 95])];
    const theme = themes.includes(saved.theme) ? saved.theme : (DEFAULTS.theme ?? "system");
    const trayTitleMode = trayModes.includes(saved.trayTitleMode) ? saved.trayTitleMode : (DEFAULTS.trayTitleMode ?? null);
    return { ...DEFAULTS, ...saved, runOutWarning, providerStatus: saved.providerStatus === true,
      sources: { ...DEFAULTS.sources, ...saved.sources }, servers, alertThresholds, theme, trayTitleMode,
      adviceLevel: ADVICE_LEVELS.includes(saved.adviceLevel) ? saved.adviceLevel : DEFAULTS.adviceLevel };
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
  // Work that ends after will-quit closed the ledger must not arm timers that read it.
  if (quitting.signal.aborted) return;
  if (ledger && settings && windowOpen()) scheduleCodexChecks();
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
    errorLog.write("prices", error);
    pricesError = "Prices could not be updated: " + error.message;
    if (force) throw new Error(pricesError);
  } finally {
    notify();
  }
}

// Opens the installer for this system in the browser, or the release page. The browser downloads it, and the
// person runs it. Copies that can replace themselves offer Update and restart instead.
async function openUpdate(installer = true) {
  const { url, download } = settings.latestRelease ?? {};
  const target = installer && typeof download === "string" && download.startsWith(RELEASES) ? download : url;
  if (typeof target === "string" && target.startsWith(RELEASES)) return shell.openExternal(target);
  throw new Error("No newer version is known.");
}

// How this copy can replace itself, or null. See desktop/updater.cjs.
function canRestart() {
  const writable = dir => { try { accessSync(dir, fsConstants.W_OK); return true; } catch { return false; } };
  return updater.inPlace({ platform: process.platform, isPackaged: app.isPackaged, execPath: process.execPath,
    windowsStore: process.windowsStore, writable });
}

// Update and restart. Only a click starts it: it downloads this computer's installer, checks it against the release's
// SHA256SUMS.txt, hands over to it and quits. The new version opens on its own.
async function installUpdate() {
  const release = settings.latestRelease;
  const plan = canRestart();
  if (!release?.sums || !isNewer(release.version, version) || !plan) throw new Error("This copy cannot update itself. Use the download or the line below.");
  if (updating) return;
  updating = { step: "download", share: 0 };
  updateError = null;
  notify();
  let dir = null;
  try {
    dir = await mkdtemp(join(tmpdir(), updater.PREFIX));
    const file = await updater.fetchVerified(release, dir, { signal: quitting.signal, progress: share => { updating.share = share; notify(); } });
    updating = { step: "install" };
    notify();
    await updater.handOver(plan, file, dir, process.pid, join(directory, updater.FAILED));
  } catch (error) {
    updating = null;
    errorLog.write("update", error);
    updateError = error.message;
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    notify();
    throw error;
  }
  app.quit();
}

function notifyNewRelease(latest, download, sums) {
  saveSettings({ notifiedRelease: latest });
  if (!Notification.isSupported()) return;
  const restart = Boolean(sums && canRestart());
  const scoop = updater.isScoop(process.platform, process.execPath);
  let body = download ? "Click to download the installer for this computer." : "Click to see what is new.";
  if (restart) body = "Open Usage Harbor to update and restart.";
  if (scoop) body = `Update with ${updater.SCOOP_UPDATE}`;
  updateNote = new Notification({ title: `Usage Harbor ${latest} is out`, body });
  updateNote.on?.("click", () => (restart || scoop ? showWindow() : void openUpdate().catch(() => {})));
  updateNote.show();
}

// Tells the person about a newer release. Downloading and installing it waits for their click.
async function checkForUpdate(every = UPDATES_EVERY, { force = false } = {}) {
  if (!force && (!settings.checkUpdates || Date.now() - settings.updatesCheckedAt < every)) return { checked: false, skipped: true };
  saveSettings({ updatesCheckedAt: Date.now() });
  try {
    const response = await fetch(`${RELEASES.replace("https://github.com/", "https://api.github.com/repos/")}latest`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "UsageHarbor" }, signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) errorLog.write("update check", `GitHub answered ${response.status}.`);
    if (!response.ok) return { checked: false, update: null, upToDate: false, error: `GitHub answered ${response.status}.` };
    const release = await response.json();
    // Turning checks off while this waited clears the notice, which this answer must not bring back.
    if (!force && !settings.checkUpdates) return { checked: false, skipped: true };
    const latest = String(release.tag_name || "").replace(/^v/, "");
    const url = String(release.html_url || "");
    const newer = isNewer(latest, version) && url.startsWith(RELEASES);
    // An x64 build running under Apple's or Windows' translation on an Arm machine gets the Arm installer.
    // A Store install updates through the Store, so it is never offered the NSIS installer.
    const download = newer && !process.windowsStore ? installerFor(release.assets, process.platform, app.runningUnderARM64Translation ? "arm64" : process.arch) : null;
    const sums = download ? sumsFor(release.assets) : null;
    const nextRelease = newer ? { version: latest, url, download, sums } : null;
    saveSettings({ latestRelease: nextRelease });
    if (newer && settings.notifiedRelease !== latest) notifyNewRelease(latest, download, sums);
    refreshSummary();
    notify();
    return { checked: true, update: nextRelease, upToDate: !newer, error: null };
  } catch (error) {
    /* Offline or rate limited. The next check tries again. */
    errorLog.write("update check", error);
    return { checked: false, update: null, upToDate: false, error: error?.message || "Could not reach GitHub." };
  }
}

function syncFolderNow() {
  if (!settings.syncFolder) {
    syncStatus = null;
    return null;
  }
  try {
    const report30d = ledger.report({ now: new Date(), days: 30, timeZone });
    const own = sync.writeDeviceSnapshot(settings.syncFolder, { deviceId: settings.deviceId, label: hostname(), report30d });
    const peers = sync.readPeerSnapshots(settings.syncFolder, own.hash);
    syncStatus = { ...peers, ownUpdatedAt: own.updatedAt, error: null };
  } catch (error) {
    errorLog.write("folder sync", error);
    syncStatus = { peers: [], peerCount: 0, combined30dCost: 0, lastSyncAt: null, error: error?.message || "Sync failed." };
  }
  notify();
  return syncStatus;
}

// Every SQLite read touches the database's -shm file, so counting it would start a read every 20 seconds forever.
// A real write still shows in the database or its -wal.
const countsAsChange = name => !String(name).endsWith("-shm");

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
        // A database file changes through its -wal companion, which still means the database changed.
        if (name && countsAsChange(name)) changed.add(file ? root : join(folder, String(name)));
      });
      watcher.on("error", () => { watcher.close(); watchers.delete(root); });
      watchers.set(root, watcher);
    } catch { /* The full read every 10 minutes still picks changes up. */ }
  }
}

function runImporter(only) {
  const full = !only;
  // Stamped at the start too, so focusing the window during a long full read does not queue another.
  if (full) lastFullImport = Date.now();
  fullRunning = full;
  importRun = runImport({
    home: scanHome, env: process.env, platform: process.platform, state: ledger.getStates(), enabled: settings.sources,
    // A server's mirror is read like an added folder, under the host's name. Servers are kept apart from the added
    // folders, so a mirror is never an account home, a session switch target or a place to copy a session to.
    extraRoots: [...settings.extraFolders, ...settings.servers.flatMap(server => remote.extraRoots(remoteDir(), [server])
      .map(root => ({ ...root, ...(root.source === "codex" && { server: server.id }) })))]
      .filter(folder => settings.sources[folder.source] !== false).map(({ source, path, label, server }) => ({ source, path, label, ...(server && { server }) })),
    copied: settings.copiedSessions,
    ...(only && { only }),
    onBatch: given => {
      ledger.commitImport(given);
      // An added Codex folder's reading names its folder, so readAccounts can find that folder's seat after a restart.
      const defaultSeat = ledger.limits(new Date()).codex?.seat ?? homeSeats.get(homes.find(home => home.kind === "codex" && home.isDefault)?.dir)?.seat;
      for (const reading of [given.limits?.codex ?? []].flat()) if (reading.account && reading.server === undefined) {
        ledger.upsertSeat({ seat: reading.seat, source: "codex", ...(reading.seat === defaultSeat ? {} : { account: reading.account }) });
      }
      if (given.rows.length) lastUpdate = new Date().toISOString();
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
    // A failed source may still hold worktree rows to repair, so the repair stays pending until a clean read.
    if (!summary.sources.some(source => source.error)) ledger.finishProjectRepair();
    // The key lists can hold thousands of paths, so they stay out of what the window is sent.
    importSummary = { ...summary, sources: summary.sources.map(({ keys, ...source }) => source) };
    for (const source of summary.sources) if (source.error) errorLog.write(`reading logs (${source.name})`, source.error);
    importError = null;
    readAccounts();
    watchRoots(summary);
    if (settings.syncFolder) syncFolderNow();
    if (pendingDigest && settings.digestAuto === true && settings.digestFolder === pendingDigest.folder
        && !summary.sources.some(source => source.error)) {
      // A save that wrote no digest keeps it pending, so the next clean import tries again.
      try { if (saveWeeklyDigest(directory, settings, pendingDigest.now)) pendingDigest = null; digestError = null; } catch (error) {
        errorLog.write("weekly digest", error);
        digestError = "Could not save the weekly digest. Check the folder and its permissions.";
      }
    }
  }).catch(error => {
    errorLog.write("reading logs", error);
    importError = "Reading logs failed: " + error.message;
  }).finally(() => {
    importRun = null;
    fullRunning = false;
    importProgress = null;
    // Counts taken during a read are stale once it ends.
    ledgerSnapshots.invalidateSources();
    checkAlerts();
    notify();
  });
  return importRun;
}

// A full read asked for during any read runs once right after it, so it sees a mirror or folder added meanwhile.
function importNow() {
  if (!importRun) return runImporter();
  fullAfter ??= importRun.then(() => {
    fullAfter = null;
    return importNow();
  });
  return fullAfter;
}

const remoteDir = () => join(directory, "remote");

const serverForSync = id => settings.servers.find(server => server.id === id);

// Copies one server's new logs into its mirror, then reads them. Its row uses the outcome saved here.
async function copyServer(id) {
  const server = serverForSync(id);
  if (!server) return;
  const started = Date.now();
  const dir = join(remoteDir(), id);
  // A mirror that is gone is filled again from the start.
  const change = await remote.sync({
    host: server.host, key: server.key, dir, since: existsSync(dir) ? server.syncedAt : null, signal: quitting.signal,
    publish: async install => {
      // The worker must see either the previous database and its sidecars or their complete replacement.
      while (importRun) await importRun;
      install();
    },
  }).then(result => {
    // A server with no tool logs yet is connected, not broken. Its row says so in a neutral chip.
    return { ...(result.torn ? {} : { syncedAt: started }), files: result.files, error: null, note: remote.skipNote(result),
      empty: !remote.extraRoots(remoteDir(), [server]).length };
  }, error => ({ error: error.message }));
  // Removed while it ran: what the run wrote after the removal goes too.
  if (!serverForSync(id)) return remote.removeMirror(remoteDir(), id);
  if (change.error) errorLog.write(`server sync (server ${settings.servers.findIndex(found => found.id === id) + 1})`, change.error);
  saveSettings({ servers: settings.servers.map(found => (found.id === id ? { ...found, ...change, lastAt: new Date().toISOString() } : found)) });
  if (change.files) void importNow();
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

// The raw seat id of the default Claude folder's login, when it has one.
const defaultClaudeSeat = () => homeSeats.get(homes.find(home => home.kind === "claude" && home.isDefault)?.dir)?.id;
// ~/.claude and every CLAUDE_CONFIG_DIR folder are default folders, so each of their logins is a default account.
const defaultClaudeSeats = () => new Set(homes.filter(home => home.kind === "claude" && home.isDefault).map(home => homeSeats.get(home.dir)?.id).filter(Boolean));

// The statusline script saves what Claude Code reports, so the real limit numbers need no token or network call.
function readStatusline() {
  let waiting;
  try { waiting = statusline.readLatest(directory); } catch { return; }
  if (!waiting.length) return;
  const key = JSON.stringify(waiting);
  if (key === statuslineSeen) return;
  statuslineSeen = key;
  const latest = waiting.at(-1);
  statuslineNote = latest.hasRateLimits === false && latest.costUsd > 0
    ? "Your latest Claude Code session reported no plan limits, so it may be billed to an API key. Check whether ANTHROPIC_API_KEY is set where you start Claude Code."
    : null;
  // One reading per folder that ran the script. The ledger keeps the newest of a seat, so one read again changes nothing.
  let landed = false;
  for (const { folder, ...reading } of waiting) {
    if (!reading.windows?.length) continue;
    // Sessions from any Claude folder can run the script, so the transcript path says whose numbers these are.
    const dir = resolve(folder ?? claudeDir());
    const home = homes.find(home => home.kind === "claude" && home.dir === dir);
    const id = homeSeats.get(dir)?.id;
    // As in readClaudeLimits: a folder with no known seat is skipped, so its numbers never land on another account.
    if (!home || !(id || home.isDefault)) continue;
    ledger.setLimit("claude", { ...reading, seat: id, isDefault: home.isDefault || defaultClaudeSeats().has(id) });
    landed = true;
  }
  if (landed) checkAlerts();
  notify();
}

// Every Claude Code, Codex and Gemini CLI home: the ones found on disk, offered until the person adds them, and the
// folders added by hand.
function listHomes() {
  const folders = settings.extraFolders.flatMap(folder => {
    const kind = Object.keys(HOME_SOURCES).find(kind => HOME_SOURCES[kind] === folder.source);
    return kind ? [{ kind, dir: dataDir(kind, resolve(folder.path)), label: folder.label, isDefault: false, added: true, found: false }] : [];
  });
  const same = (a, b) => a.kind === b.kind && a.dir === b.dir;
  const found = findHomes({ home: scanHome, env: process.env }).map(home => {
    const folder = home.isDefault ? null : folders.find(folder => same(folder, home));
    // An added folder goes by the name the person gave it, which is also the account its calls are grouped under.
    return { ...home, label: folder?.label ?? home.label, added: home.isDefault || Boolean(folder), found: true };
  });
  // The window names a home by this id, so it never sends a path back.
  return [...found, ...folders.filter(folder => !found.some(home => same(home, folder)))]
    .map(home => ({ ...home, id: createHash("sha256").update(`${home.kind}\n${home.dir}`).digest("hex").slice(0, 16) }));
}

function codexHomeSeat(home, seats, visible, checked) {
  const folder = settings.extraFolders.find(item => item.source === "codex" && resolve(item.path) === home.dir);
  const bound = folder?.codexCheck === true && folder.codexCheckBlocked !== true ? folder.codexCheckSeat : null;
  const unknown = createHash("sha256").update(`codex-folder:${home.label}`).digest("hex").slice(0, 16);
  return seats.find(item => item.source === "codex" && item.seat === bound)?.seat
    ?? seats.filter(item => item.source === "codex" && item.account === home.label
      && (folder?.codexCheckBlocked !== true || item.seat === unknown))
      .sort((a, b) => Number(visible.has(b.seat)) - Number(visible.has(a.seat))
        || Number(checked.has(b.seat)) - Number(checked.has(a.seat)) || b.updatedAt.localeCompare(a.updatedAt))[0]?.seat;
}

// Which organization each Claude folder is signed in to. Only the fields accounts.cjs names are read.
function readAccounts() {
  homes = listHomes();
  const seats = ledger.seats();
  const limits = ledger.limits(new Date()).codex?.bySeat ?? [];
  const checked = new Set(limits.filter(row => row.origin === "codex-check").map(row => row.seat));
  const visible = new Set(limits.map(row => row.seat));
  // The default folder is read last, so a seat that another folder shares keeps the default folder's name.
  for (const home of [...homes].sort((a, b) => a.isDefault - b.isDefault)) {
    // An added Codex folder has the seat its newest reading came from. The default one's comes from the Codex check.
    if (home.kind === "codex" && !home.isDefault) {
      const seat = codexHomeSeat(home, seats, visible, checked);
      if (seat) homeSeats.set(home.dir, { id: seat, seat });
      else homeSeats.delete(home.dir);
    }
    if (home.kind !== "claude") continue;
    const account = readClaudeAccount(home.dir, { home: scanHome });
    if (!account?.orgId) { homeSeats.delete(home.dir); continue; }
    const seat = ledger.upsertSeat({ seat: account.orgId, source: "claude", account: home.isDefault ? null : home.label, label: home.label,
      orgName: account.orgName, orgType: account.orgType, seatTier: account.seatTier, role: account.role, email: account.email });
    // One organization and one email is one login, however many folders hold it. Only a hash of the two goes to the window.
    const login = account.email ? createHash("sha256").update(`${account.orgId}\n${account.email.toLowerCase()}`).digest("hex").slice(0, 16) : null;
    homeSeats.set(home.dir, { id: account.orgId, seat, login });
  }
}

// Claude Code and the Claude desktop app keep their last usage answer on disk, so limits need no setup and no network call.
function readClaudeLimits() {
  const readings = [];
  const own = defaultClaudeSeats();
  for (const home of homes) {
    if (home.kind !== "claude") continue;
    const id = homeSeats.get(home.dir)?.id;
    // A reading without a seat counts for the default account, so another folder's is kept only with its seat.
    if (!id && !home.isDefault) continue;
    // Only ~/.claude keeps its settings file beside it in home, as in readClaudeAccount.
    const reading = readClaudeCache(join(home.dir === resolve(scanHome, ".claude") ? scanHome : home.dir, ".claude.json"));
    // Another folder signed in to a default folder's login reads the same account, so its reading stays the default's.
    if (reading) readings.push({ ...reading, seat: id, isDefault: home.isDefault || own.has(id) });
  }
  const app = readClaudeAppHistory({ home: scanHome, platform: process.platform });
  if (app) {
    const { org, ...sample } = app;
    // The desktop app can be signed in to any account, so a sample goes to the seat of the folder with its org, and one
    // whose org no folder has is skipped. A sample with no org stays seatless.
    if (!org) readings.push(sample);
    else if (homes.some(home => home.kind === "claude" && homeSeats.get(home.dir)?.id === org)) {
      readings.push({ ...sample, seat: org, isDefault: own.has(org) });
    }
  }
  if (!readings.length) return;
  // The ledger files each under the time the tool saw it, so an old file never replaces a fresher statusline reading.
  for (const reading of readings) ledger.setLimit("claude", reading);
  checkAlerts();
  notify();
}

// An app started from Finder has a bare PATH, so the usual install folders are searched too. Windows runs only a
// plain codex.exe, because the npm shim is a script that needs a shell.
function codexPath() {
  const name = process.platform === "win32" ? "codex.exe" : "codex";
  const dirs = [...(process.env.PATH || "").split(delimiter), "/opt/homebrew/bin", "/usr/local/bin", join(scanHome, ".local", "bin")];
  return dirs.filter(Boolean).map(dir => join(dir, name)).find(file => {
    try { return statSync(file).isFile(); } catch { return false; }
  });
}

const windowOpen = () => Boolean(window && !window.isDestroyed());

// Opt-in: asks the person's own Codex for its plan limits. One check runs at a time.
function runCodexCheck() {
  if (!settings.codexCheck) return Promise.resolve();
  const seat = defaultCodexSeat();
  const wait = codexCheckDelay(codexLatestStart(codexCheckStartedAt, seat, codexSeatStartedAt), Date.now(), 0, powerMonitor?.isOnBatteryPower?.() ?? false);
  if (wait) return Promise.resolve({ throttledUntil: new Date(Date.now() + wait).toISOString() });
  if (!codexRun) {
    codexCheckStartedAt = Date.now();
    if (seat) codexSeatStartedAt.set(seat, codexCheckStartedAt);
  }
  codexRun ??= (async () => {
    const file = codexPath();
    const result = file ? await checkCodex({ codexPath: file, signal: quitting.signal }) : { error: "codex-missing" };
    // Turned off while Codex answered: the answer is dropped.
    if (!settings.codexCheck) return;
    if (!result.error) {
      const { account, planType, windows, origin, observedAt, resetCredits } = result;
      // Only the raw id goes in, which the ledger hashes. The email and workspace go to the seat alone.
      ledger.setLimit("codex", { origin, observedAt, seat: account.id, plan: planType, windows, resetCredits });
      if (account.id) {
        const seat = ledger.upsertSeat({ seat: account.id, source: "codex", account: null, label: "default", orgName: account.workspace,
          seatTier: planType, email: account.email });
        homeSeats.set(resolve(process.env.CODEX_HOME || join(scanHome, ".codex")), { id: account.id, seat });
        codexSeatStartedAt.set(seat, Math.max(codexSeatStartedAt.get(seat) ?? 0, codexCheckStartedAt));
      }
      checkAlerts();
    }
    if (result.error) errorLog.write("Codex check", result.error);
    codexCheck = { lastAt: new Date().toISOString(), error: result.error ?? null };
  })().catch(error => {
    errorLog.write("Codex check", error);
    codexCheck = { lastAt: new Date().toISOString(), error: "codex-error" };
  }).finally(() => {
    codexRun = null;
    notify();
  });
  return codexRun;
}


// Bind consent to the directory selected, not a different directory later placed at the same path.
function codexFolderIdentity(path) {
  try {
    const stat = statSync(path);
    return stat.isDirectory() ? { path: realpathSync(path), dev: stat.dev, ino: stat.ino } : null;
  } catch { return null; }
}
const sameCodexFolder = folder => {
  const current = codexFolderIdentity(folder.path);
  const saved = folder.codexCheckIdentity;
  return Boolean(current && saved && current.path === saved.path && current.dev === saved.dev && current.ino === saved.ino);
};

function blockExtraCodexFolder(folder, error) {
  revokeExtraCodexCheck(folder);
  homeSeats.delete(resolve(folder.path));
  saveSettings({ extraFolders: settings.extraFolders.map(item => item.id === folder.id
    ? { ...item, codexCheckBlocked: true, codexCheckError: error } : item) });
}

// Extra checks use only folders whose own switch is on, and a revoked run cannot write its answer.
function runExtraCodexCheck(folder) {
  if (folder.codexCheck !== true || folder.codexCheckBlocked === true || extraCodexRuns.has(folder.id)) return;
  const knownSeat = folder.codexCheckSeat ?? homeSeats.get(resolve(folder.path))?.seat;
  if (codexCheckDelay(codexLatestStart(extraCodexStartedAt.get(folder.id), knownSeat, codexSeatStartedAt), Date.now(), 0, powerMonitor?.isOnBatteryPower?.() ?? false)) return;
  if (!sameCodexFolder(folder)) {
    blockExtraCodexFolder(folder, "codex-home-changed");
    extraCodexStatus.set(folder.id, { lastAt: new Date().toISOString(), error: "codex-home-changed" });
    notify();
    return;
  }
  const controller = new AbortController();
  const run = { controller, startedAt: Date.now() };
  extraCodexStartedAt.set(folder.id, run.startedAt);
  if (knownSeat) codexSeatStartedAt.set(knownSeat, run.startedAt);
  extraCodexRuns.set(folder.id, run);
  void (async () => {
    const file = codexPath();
    const result = file ? await checkCodex({ codexPath: file, codexHome: resolve(folder.path),
      signal: AbortSignal.any([quitting.signal, controller.signal]) }) : { error: "codex-missing" };
    const current = settings.extraFolders.find(item => item.id === folder.id && item.source === "codex");
    if (controller.signal.aborted || current?.codexCheck !== true || extraCodexRuns.get(folder.id) !== run) return;
    if (!sameCodexFolder(folder) || !sameCodexFolder(current)) {
      blockExtraCodexFolder(current, "codex-home-changed");
      run.error = "codex-home-changed";
      return;
    }
    if (result.error || !result.account?.id) {
      run.error = result.error ?? "codex-no-account";
      return;
    }
    const { account, planType, windows, origin, observedAt, resetCredits } = result;
    const hash = /^[0-9a-f]{16}$/.test(account.id) ? account.id : createHash("sha256").update(account.id).digest("hex").slice(0, 16);
    if (current.codexCheckSeat && current.codexCheckSeat !== hash) {
      blockExtraCodexFolder(current, "codex-account-changed");
      run.error = "codex-account-changed";
      return;
    }
    if (!current.codexCheckSeat) saveSettings({ extraFolders: settings.extraFolders.map(item => item.id === current.id ? { ...item, codexCheckSeat: hash } : item) });
    const own = ledger.limits(new Date()).codex?.seat === hash
      || homes.some(home => home.kind === "codex" && home.isDefault && homeSeats.get(home.dir)?.seat === hash);
    ledger.setLimit("codex", { origin, observedAt, seat: account.id, account: current.label, isDefault: false, plan: planType, windows, resetCredits });
    const seat = ledger.upsertSeat({ seat: account.id, source: "codex", ...(own ? {} : { account: current.label, label: current.label }),
      orgName: account.workspace, seatTier: planType, email: account.email });
    homeSeats.set(resolve(current.path), { id: account.id, seat });
    codexSeatStartedAt.set(seat, Math.max(codexSeatStartedAt.get(seat) ?? 0, run.startedAt));
    checkAlerts();
  })().catch(error => { errorLog.write("Codex check (added folder)", error); run.error = "codex-error"; }).finally(() => {
    if (run.error && run.error !== "codex-error") errorLog.write("Codex check (added folder)", run.error);
    if (extraCodexRuns.get(folder.id) === run) {
      extraCodexRuns.delete(folder.id);
      extraCodexStatus.set(folder.id, { lastAt: new Date().toISOString(), startedAt: run.startedAt, error: run.error ?? null });
    }
    notify();
  });
}

function stopExtraCodexCheck(id) {
  const run = extraCodexRuns.get(id);
  if (run) { extraCodexRuns.delete(id); run.controller.abort(); }
  extraCodexStatus.delete(id);
}

// A shared seat keeps its check while another switch still authorizes it.
function revokeExtraCodexCheck(folder) {
  const seat = folder?.codexCheckSeat;
  if (!seat) return;
  const own = settings.codexCheck && (ledger.limits(new Date()).codex?.seat === seat
    || homes.some(home => home.kind === "codex" && home.isDefault && homeSeats.get(home.dir)?.seat === seat));
  const other = settings.extraFolders.find(item => item.id !== folder.id && item.source === "codex"
    && item.codexCheck === true && item.codexCheckBlocked !== true && item.codexCheckSeat === seat);
  if (!(own || other) || !ledger.rebindCodexCheck(seat, folder.label, other?.label, Boolean(own))) ledger.revokeCodexCheck(seat);
}

function defaultCodexSeat() {
  return ledger.limits(new Date()).codex?.seat ?? homeSeats.get(homes.find(home => home.kind === "codex" && home.isDefault)?.dir)?.seat;
}

function folderSeat(folder) {
  return folder.codexCheckSeat ?? homeSeats.get(resolve(folder.path))?.seat;
}

function codexCheckDue(lastAt, seat, account, isDefault) {
  if (!lastAt) return true;
  const now = new Date();
  const limits = ledger.limits(now).codex;
  const reading = isDefault ? limits : limits?.bySeat?.find(item => item.seat === seat);
  const recent = ledger.codexUsedRecently(seat ?? null, account ?? null, isDefault, now);
  const interval = codexCheckInterval(settings.codexCheckEvery, reading?.windows ?? [], recent,
    settings.alertThresholds?.[0] ?? 80, powerMonitor?.isOnBatteryPower?.() ?? false);
  return now.getTime() - (typeof lastAt === "number" ? lastAt : Date.parse(lastAt)) >= interval;
}

function runExtraCodexChecks() {
  let started = false;
  // The folder that waited longest goes first, so folders sharing a seat take turns at its cooldown.
  const waited = folder => extraCodexStartedAt.get(folder.id) ?? 0;
  for (const folder of [...settings.extraFolders].sort((a, b) => waited(a) - waited(b))) {
    // Each folder is due from its own last check. runExtraCodexCheck holds the shared seat's cooldown.
    if (folder.source === "codex" && folder.codexCheck === true && codexCheckDue(extraCodexStartedAt.get(folder.id), folderSeat(folder), folder.label, false)) {
      const running = extraCodexRuns.has(folder.id);
      runExtraCodexCheck(folder);
      started ||= !running && extraCodexRuns.has(folder.id);
    }
  }
  return started;
}

// Arm one timer for the earliest account deadline; changes to usage, settings or power re-arm it.
function scheduleCodexChecks(minDelay = 0) {
  clearTimeout(codexTimer);
  codexTimer = null;
  if (!windowOpen() || !ledger || !settings) return;
  const now = Date.now();
  const battery = powerMonitor?.isOnBatteryPower?.() ?? false;
  const limits = ledger.limits(new Date(now)).codex;
  const delay = (started, seat, account, isDefault) => {
    const reading = isDefault ? limits : limits?.bySeat?.find(item => item.seat === seat);
    const recent = ledger.codexUsedRecently(seat ?? null, account ?? null, isDefault, new Date(now));
    const interval = codexCheckInterval(settings.codexCheckEvery, reading?.windows ?? [], recent, settings.alertThresholds?.[0] ?? 80, battery);
    // Due from its own last check, and never inside the shared seat's cooldown.
    return Math.max(codexCheckDelay(started ?? null, now, interval, battery),
      codexCheckDelay(codexLatestStart(started, seat, codexSeatStartedAt), now, 0, battery));
  };
  const delays = [];
  if (settings.codexCheck && !codexRun) delays.push(delay(codexCheckStartedAt, defaultCodexSeat(), null, true));
  for (const folder of settings.extraFolders) {
    if (folder.source === "codex" && folder.codexCheck === true && !folder.codexCheckBlocked && !extraCodexRuns.has(folder.id)) {
      delays.push(delay(extraCodexStartedAt.get(folder.id), folderSeat(folder), folder.label, false));
    }
  }
  if (!delays.length) return;
  codexTimer = setTimeout(() => {
    codexTimer = null;
    if (!windowOpen()) return;
    const wasRunning = Boolean(codexRun);
    const seat = defaultCodexSeat();
    const runDefault = () => {
      if (settings.codexCheck && codexCheckDue(codexCheckStartedAt, seat, null, true)) void runCodexCheck();
    };
    // A folder on the default seat that waited longer goes first, so the default check cannot take every shared turn.
    const folderFirst = Boolean(seat) && settings.extraFolders.some(folder => folder.source === "codex" && folder.codexCheck === true
      && !folder.codexCheckBlocked && folderSeat(folder) === seat && (extraCodexStartedAt.get(folder.id) ?? 0) < (codexCheckStartedAt ?? 0));
    if (!folderFirst) runDefault();
    const extraStarted = runExtraCodexChecks();
    if (folderFirst) runDefault();
    const started = extraStarted || (!wasRunning && Boolean(codexRun));
    scheduleCodexChecks(started ? 0 : 300000);
  }, Math.max(1, typeof minDelay === "number" ? minDelay : 0, Math.min(...delays))).unref();
}

function autoCheckInterval(now = new Date()) {
  if (!ledger || !settings) return null;
  const battery = powerMonitor?.isOnBatteryPower?.() ?? false;
  const limits = ledger.limits(now).codex;
  const intervalFor = (seat, account, isDefault) => {
    const reading = isDefault ? limits : limits?.bySeat?.find(item => item.seat === seat);
    const recent = ledger.codexUsedRecently(seat ?? null, account ?? null, isDefault, now);
    return codexCheckInterval("auto", reading?.windows ?? [], recent, settings.alertThresholds?.[0] ?? 80, battery);
  };
  const intervals = [];
  if (settings.codexCheck) intervals.push(intervalFor(defaultCodexSeat(), null, true));
  for (const folder of settings.extraFolders) {
    if (folder.source === "codex" && folder.codexCheck === true && !folder.codexCheckBlocked) {
      intervals.push(intervalFor(folderSeat(folder), folder.label, false));
    }
  }
  return intervals.length ? Math.min(...intervals) : null;
}

// A symlinked folder and its target are one folder.
function realDir(dir) {
  try { return realpathSync(dir); } catch { return resolve(dir); }
}

// The bridge can go into every Claude folder: found, offered or added by hand. The window names one by its home id,
// and main still checks its real path is one of the Claude homes, so a settings.json elsewhere is never written.
function bridgeHome(id) {
  const home = typeof id === "string" ? homes.find(home => home.kind === "claude" && home.id === id) : null;
  if (!home || !listHomes().some(found => found.kind === "claude" && realDir(found.dir) === realDir(home.dir))) throw new Error("Unknown folder.");
  return home;
}

// One entry per Claude folder. The top level is the default folder's, which the first launch offer turns on.
function statuslineView() {
  const lastSeenAt = statusline.lastSeen(directory);
  const folders = homes.filter(home => home.kind === "claude").map(({ id, label, dir, isDefault }) => {
    try {
      const current = statusline.status({ claudeDir: dir, dataDir: directory });
      const warning = spendWarning.status({ claudeDir: dir, dataDir: directory });
      if (warningRepairErrors.has(dir)) warning.error = warningRepairErrors.get(dir);
      return { id, label, dir, isDefault, available: existsSync(dir), installed: current.installed, previous: current.previous ?? null, error: current.error ?? null, warning };
    } catch (error) {
      return { id, label, dir, isDefault, available: false, installed: false, previous: null, error: error.message };
    }
  });
  const own = folders.find(folder => folder.dir === resolve(claudeDir())) ?? { id: null, available: false, installed: false, previous: null, error: null };
  // lastSeenAt is when Claude Code last ran. Sessions billed to an API key share no limits, so the last reading that
  // carried limits has its own time.
  return { id: own.id, available: own.available, installed: own.installed, previous: own.previous, error: own.error, folders,
    lastSeenAt, limitsSeenAt: ledger.limitAt("claude", "statusline"), note: statuslineNote };
}

const serverLimitsView = now => ledger.serverLimits(settings.servers.map(server => ({ id: server.id, label: remote.labelOf(server) })), now);

function checkAlerts() {
  const now = new Date();
  const servers = serverAlertRows(serverLimitsView(now), LIMIT_LABELS);
  const limits = { ...ledger.limits(now), ...Object.fromEntries(servers.map(([source, , reading]) => [source, reading])) };
  const labels = [...LIMIT_LABELS, ...servers];
  const { send, alerted } = alertsToSend(limits, settings.alertThresholds, settings.alerted, labels);
  const runOut = alertsToSend(limits, [], settings.runOutAlerted, labels, true, settings.runOutWarning, (source, seat, window) => ledger.hasLimitReadings(source, seat, window, now));
  const notices = [...send, ...runOut.send.filter(alert => !send.some(sent => sent.source === alert.source && sent.seat === alert.seat && sent.window === alert.window))
    .map(alert => ({ ...alert, runOutOnly: true }))];
  const seats = notices.length ? ledger.seats() : [];
  for (const alert of notices) {
    const { seat } = alert;
    // Another folder's seat is named, so two seats of one tool can be told apart.
    // An added Codex folder's seat has no organization label, so it goes by the folder's name.
    const found = seats.find(one => one.seat === seat);
    const name = found?.label ?? found?.account;
    const account = name && name !== "default" ? ` (${name})` : "";
    tell(alertTitle(alert, account), alertBody(alert, when));
  }
  const runOutAlerted = runOut.alerted;
  if (JSON.stringify(alerted) !== JSON.stringify(settings.alerted) || JSON.stringify(runOutAlerted) !== JSON.stringify(settings.runOutAlerted)) {
    saveSettings({ alerted, runOutAlerted });
  }
}

// Today's line for the menu bar and the statusline script.
function refreshSummary() {
  const today = ledger.report({ now: new Date(), days: 1, timeZone });
  if (tray) {
    // A source where only other seats have readings has nothing to say about the default account.
    const limits = Object.fromEntries(Object.entries(today.limits).map(([source, limit]) => [source, limit?.kind === "none" ? null : limit]));
    const update = settings.latestRelease && isNewer(settings.latestRelease.version, version) ? settings.latestRelease.version : null;
    const titleMode = settings.trayTitleMode ?? (settings.trayTitle ? "cost" : "off");
    tray.update({ today: today.totals.cost, tools: today.tools, limits, update, restart: Boolean(update && settings.latestRelease.sums && canRestart()),
      scoop: updater.isScoop(process.platform, process.execPath), scoopCommand: updater.SCOOP_UPDATE, relay: { running: Boolean(relay), paused: settings.relayPaused }, showTitle: settings.trayTitle, titleMode });
  }
  const parts = [`Today ${money(today.totals.cost)}`];
  for (const [source, label] of LIMIT_LABELS) {
    const limit = today.limits?.[source];
    if (limit?.kind === "actual" && limit.usedPercent != null) parts.push(`${label} ${limitName(limit.name)} ${Math.round(limit.usedPercent)}%`);
  }
  // The line names the default account's Claude limit, so only the Claude folders on that account print it. A session
  // in any other folder prints its own numbers. line.txt is what a script from before 2.1 prints.
  const shown = today.limits?.claude?.kind === "actual" ? today.limits.claude.seat : null;
  const mine = home => (shown ? homeSeats.get(home.dir)?.seat === shown : home.isDefault);
  const claude = homes.filter(home => home.kind === "claude");
  try {
    statusline.writeLine(directory, parts.join(" · "));
    // Folders that link to one settings.json share one line, so a folder on another account takes it back last.
    for (const home of [...claude.filter(mine), ...claude.filter(home => !mine(home))]) statusline.writeLine(directory, mine(home) ? parts.join(" · ") : "", home.dir);
  } catch { /* The script falls back to its own numbers. */ }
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
    // The spellchecker can download dictionaries on Windows and Linux, a request the app does not promise.
    webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false,
      spellcheck: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  window.once("ready-to-show", () => window.show());
  window.on("focus", () => {
    importChanged();
    void checkForUpdate(UPDATES_SOON);
    if (!fullRunning && Date.now() - lastFullImport > 120000) void importNow();
  });
  window.loadFile(index);
  readClaudeLimits();
  if (codexCheckDue(codexCheckStartedAt, defaultCodexSeat(), null, true)) void runCodexCheck();
  runExtraCodexChecks();
  scheduleCodexChecks();
}

// The window names a folder by its id and only a home that findHomes found on disk answers, so a command or a copy
// never reaches a path the window made up.
function knownHome(tool, id) {
  if (!Object.hasOwn(HOME_SOURCES, tool)) throw new Error("Unknown tool.");
  const home = typeof id === "string" ? homes.find(home => home.found && home.kind === tool && home.id === id) : null;
  if (!home) throw new Error("Unknown folder.");
  return home;
}
const fields = input => input && typeof input === "object" && !Array.isArray(input) ? input : {};

function handler(name, fn) {
  ipcMain.handle("harbor:" + name, async (event, ...args) => {
    // The window routes with #overview and the like, so the hash is not part of the check.
    if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame?.url.split("#")[0] !== localPage
        || event.senderFrame.parent) throw new Error("Invalid desktop caller.");
    return fn(...args);
  });
}

// Files, folders and errors come from the last full read. Call counts come from the ledger, which keeps every call.
function sourcesView(rows) {
  const count = (id, account) => rows.find(row => row.source === id && (row.account ?? null) === account);
  const found = new Map((importSummary?.sources ?? []).map(source => [source.id, source]));
  const defaults = SOURCES.map(([id, name]) => ({
    id, enabled: settings.sources[id] !== false, reading: !importSummary, ...found.get(id),
    // The list's own name, which says which forks and editors a reader covers, wins over the importer's short one.
    name, rows: count(id, null)?.rows ?? 0, lastAt: count(id, null)?.lastAt ?? null,
  }));
  // One entry per extra folder, so the window can show what each second account holds.
  const extras = settings.extraFolders.map(folder => ({
    id: folder.source, name: SOURCES.find(([id]) => id === folder.source)?.[1] ?? folder.source, account: folder.label,
    folderId: folder.id, path: folder.path, enabled: settings.sources[folder.source] !== false, found: existsSync(folder.path),
    rows: count(folder.source, folder.label)?.rows ?? 0, lastAt: count(folder.source, folder.label)?.lastAt ?? null,
  }));
  // One entry per tool found on each server.
  const servers = settings.servers.flatMap(server => SOURCES.filter(([id]) => count(id, remote.labelOf(server))).map(([id, name]) => ({
    id, name, account: remote.labelOf(server), server: server.id, enabled: settings.sources[id] !== false, found: true,
    rows: count(id, remote.labelOf(server)).rows, lastAt: count(id, remote.labelOf(server)).lastAt,
  })));
  return [...defaults, ...extras, ...servers];
}

// Each added server with its last sync and what its calls cost in the range on show. The mirror's path stays here.
function serversView(since, until) {
  const totals = settings.servers.length ? ledger.accountTotals(since, until) : [];
  return settings.servers.map(server => {
    const total = totals.find(row => row.account === remote.labelOf(server));
    return { id: server.id, host: server.host, label: remote.labelOf(server), lastAt: server.lastAt ?? null, error: server.error ?? null, note: server.note ?? null, empty: server.empty === true,
      steps: server.error ? remote.steps(server.error, { host: server.host, key: server.key, row: true }) : null,
      files: server.files ?? 0, syncing: serverSync.has(server.id), autoSyncMinutes: autoSyncMinutes(server), cost: total?.cost ?? 0, calls: total?.calls ?? 0 };
  });
}

// Each limit source's accounts for the planner, the default first, then every other seat with a live reading and the
// folder it belongs to. account is the label its calls carry, only for a folder that is read.
function plannerSeats(limits) {
  return Object.fromEntries(Object.entries(limits).map(([source, limit]) => {
    const others = (limit?.bySeat ?? []).filter(reading => !(limit.kind === "actual" && reading.seat === limit.seat)).map(reading => {
      const home = homes.find(home => home.kind === source && (homeSeats.get(home.dir)?.seat === reading.seat
        || (source === "codex" && !home.isDefault && reading.unverified
          && createHash("sha256").update(`codex-folder:${home.label}`).digest("hex").slice(0, 16) === reading.seat)));
      return { seat: reading.seat, isDefault: false, label: home?.label ?? null, dir: home?.dir ?? null, account: home?.added ? home.label : null,
        ...(source === "codex" && !reading.unverified && reading.seat ? { verified: true } : {}) };
    });
    const seat = limit?.kind === "actual" ? limit.seat ?? null : null;
    return [source, [{ seat, isDefault: true, label: "default", dir: null, account: null,
      ...(source === "codex" && seat ? { verified: true } : {}) }, ...others]];
  }));
}

function accountsView() {
  const seats = ledger.seats();
  // found tells the window which homes knownHome answers for, so the switch card offers only those.
  return homes.map(({ id, label, kind, dir, isDefault, added, found }) => {
    const primary = homeSeats.get(dir)?.seat;
    const folderSeat = kind === "codex" && !isDefault ? createHash("sha256").update(`codex-folder:${label}`).digest("hex").slice(0, 16) : null;
    const folder = kind === "codex" && !isDefault && added
      ? settings.extraFolders.find(item => item.source === "codex" && resolve(item.path) === dir) : null;
    return { id, label, kind, dir, isDefault, added, found, login: homeSeats.get(dir)?.login ?? null,
      ...(folder ? { codexCheck: folder.codexCheck === true, codexCheckStatus: folder.codexCheckBlocked === true
        ? { error: folder.codexCheckError ?? "codex-account-changed" } : extraCodexStatus.get(folder.id) ?? null } : {}),
      seats: seats.filter(seat => seat.seat === primary || seat.seat === folderSeat)
        .sort((a, b) => Number(b.seat === primary) - Number(a.seat === primary))
        .map(seat => seat.seat === folderSeat ? { ...seat, folderOnly: true } : seat) };
  });
}


function staleLimitView(now, limits) {
  const stale = ledger.staleLimits(now);
  const claudeHomes = homes.filter(home => home.kind === "claude" && (home.isDefault || homeSeats.has(home.dir)));
  for (const reading of statusline.readStale(directory, claudeHomes, now.getTime())) {
    const seat = homeSeats.get(reading.folder)?.seat ?? null;
    stale.claude.push({ seat, origin: "statusline", observedAt: reading.observedAt, windows: reading.windows });
  }
  for (const [source, readings] of Object.entries(stale)) {
    // A reading without a seat is the default folder's, so it counts as that folder's seat.
    const fallback = homeSeats.get(homes.find(home => home.kind === source && home.isDefault)?.dir)?.seat ?? null;
    const own = seat => seat ?? fallback;
    // Only the newest old reading per seat and window is shown, whatever its origin.
    const newest = new Map();
    for (const reading of readings) for (const name of reading.windows) {
      const key = `${own(reading.seat)}|${name}`;
      if (!(newest.get(key)?.observedAt >= reading.observedAt)) newest.set(key, reading);
    }
    stale[source] = readings.flatMap(reading => {
      const live = limits[source]?.bySeat?.find(row => own(row.seat) === own(reading.seat));
      const windows = reading.windows.filter(name => newest.get(`${own(reading.seat)}|${name}`) === reading
        && !(live && live.observedAt >= reading.observedAt && live.windows.some(window => window.name === name)));
      return windows.length ? [{ ...reading, windows }] : [];
    });
  }
  return stale;
}

function compareModelOptions() {
  const overrides = Object.fromEntries(ledger.prices().map(price => [price.model, price]));
  const models = { ...Object.fromEntries(Object.keys(overrides).map(model => [model, { mode: "chat" }])), ...catalog.models };
  return Object.entries(models).filter(([model, entry]) => {
    if (entry.mode === "embedding") return false;
    const price = overrides[model] ?? entry;
    return Number.isFinite(price.input) && Number.isFinite(price.output)
      && [price, ...(overrides[model] ? [] : entry.tiers ?? [])].some(rate => [rate.input, rate.output, rate.cached, rate.cacheRead, rate.cacheWrite, rate.cacheWrite1h].some(value => value > 0));
  }).map(([model]) => model);
}

function validCompareModels(value, options = compareModelOptions()) {
  return Array.isArray(value) && value.length <= 10 && new Set(value).size === value.length
    && value.every(model => typeof model === "string" && options.includes(model));
}

function recentProviderStatus(readings, rows) {
  const sources = { claude: [HOME_SOURCES.claude], copilot: ["copilot", "copilot-chat"] };
  return Object.fromEntries(Object.entries(readings).filter(([key]) => rows.some(row => sources[key]?.includes(row.source))));
}

async function state(range) {
  const days = RANGES.includes(range) ? range : 30;
  const now = new Date();
  const { report, sources } = await ledgerSnapshots.read({ now, days, timeZone });
  const compareModelOptionsList = compareModelOptions();
  return {
    ...report,
    staleLimits: staleLimitView(now, report.limits),
    serverLimits: serverLimitsView(now),
    version,
    firstRun: !settings.onboarded,
    range: days,
    comparisonRanges: RANGES,
    updatedAt: lastUpdate,
    sources: sourcesView(sources),
    servers: serversView(report.rangeStart, now.toISOString()),
    folderSources: [...FOLDER_SOURCES],
    accounts: accountsView(),
    // The last synced OpenAI bill, shown in Sources and settings.
    official: ledger.official(),
    codexCheck: { enabled: settings.codexCheck, ...codexCheck, autoIntervalMs: autoCheckInterval(now) },
    providerStatus: settings.providerStatus ? recentProviderStatus(statusReadings, ledger.recentSources(new Date(now.getTime() - 7 * 86400000).toISOString(), now.toISOString())) : {},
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
    update: settings.latestRelease && isNewer(settings.latestRelease.version, version)
      ? { ...settings.latestRelease, ...(updater.isScoop(process.platform, process.execPath) ? { scoop: true, scoopCommand: updater.SCOOP_UPDATE } : {}), restart: Boolean(settings.latestRelease.sums && canRestart()), progress: updating, error: updateError } : null,
    whatsNew: !isNewer("2.3.0", version) && settings.onboarded && settings.whatsNewSeen !== "2.3.0",
    survey: settings.onboarded && !settings.surveyDismissed && Date.now() - settings.firstRunAt >= SURVEY_AFTER,
    settings: {
      providerStatus: settings.providerStatus, codexCheckEvery: settings.codexCheckEvery, serverSyncEvery: settings.serverSyncEvery,
      openAtLogin: settings.openAtLogin, trayTitle: settings.trayTitle,
      trayTitleMode: settings.trayTitleMode ?? (settings.trayTitle ? "cost" : "off"), autoPrices: settings.autoPrices,
      relayPaused: settings.relayPaused, sources: settings.sources, adminKeySaved: secrets.status(), loginItemSupported,
      alertThresholds: settings.alertThresholds, runOutWarning: settings.runOutWarning, extraFolders: settings.extraFolders, checkUpdates: settings.checkUpdates,
      theme: settings.theme, syncFolder: settings.syncFolder,
      digestAuto: settings.digestAuto === true && typeof settings.digestFolder === "string" && !!settings.digestFolder,
      digestFolder: typeof settings.digestFolder === "string" ? settings.digestFolder : null, digestError,
      compareModelOptions: compareModelOptionsList,
      compareModelProviders: Object.fromEntries(compareModelOptionsList.map(model => [model, catalog.models[model]?.provider])),
      compareModels: validCompareModels(settings.compareModels, compareModelOptionsList) ? settings.compareModels : [],
      adviceLevel: settings.adviceLevel,
    },
    // address is the picker's key for the network phone view serves on, so a reopened window still shows it.
    phone: phoneView ? { url: phoneView.url, address: phoneView.address } : null,
    phoneInterfaces: phone.localInterfaces(networkInterfaces()),
    sync: syncStatus,
    issue: ledgerIssue || importError,
    errorLog: Boolean(errorLog.file()),
  };
}

function setSetting(name, value) {
  if (name === "whatsNewSeen") {
    if (value !== "2.3.0") throw new Error("Unknown release.");
    saveSettings({ whatsNewSeen: value });
    return notify();
  }
  if (name === "codexCheckEvery") {
    if (!["auto", "15min", "hour"].includes(value)) throw new Error("Unknown Codex check interval.");
    saveSettings({ codexCheckEvery: value });
    return notify();
  }
  if (name === "serverSyncEvery") {
    if (!validServerSyncPace(value)) throw new Error("Unknown server sync interval.");
    saveSettings({ serverSyncEvery: value });
    serverSync.setPace(value, settings.servers.map(server => server.id));
    return notify();
  }
  if (name === "compareModels") {
    // An add or a remove applies to the saved list, so two quick edits made before a redraw cannot undo each other.
    const saved = validCompareModels(settings.compareModels) ? settings.compareModels : [];
    const { add, remove } = value ?? {};
    const next = remove !== undefined ? saved.filter(model => model !== remove)
      : add !== undefined ? (saved.includes(add) ? saved : [...saved, add]) : value;
    if (!validCompareModels(next)) throw new Error("Choose up to 10 priced models.");
    saveSettings({ compareModels: next });
    return notify();
  }
  if (name === "theme") {
    if (!THEMES.includes(value)) throw new Error("Unknown theme.");
    saveSettings({ theme: value });
    nativeTheme.themeSource = value;
    return notify();
  }
  if (name === "adviceLevel") {
    if (!ADVICE_LEVELS.includes(value)) throw new Error("Unknown advice level.");
    saveSettings({ adviceLevel: value });
    return notify();
  }
  if (name === "trayTitleMode") {
    if (!TRAY_MODES.includes(value)) throw new Error("Unknown menu bar mode.");
    saveSettings({ trayTitleMode: value, trayTitle: value !== "off" });
    notify();
    return refreshSummary();
  }
  if (name === "runOutWarning") {
    if (!RUN_OUT_WARNINGS.includes(value)) throw new Error("Unknown run-out warning.");
    saveSettings({ runOutWarning: value });
    return notify();
  }
  if (typeof value !== "boolean") throw new Error("Unknown setting.");
  if (name === "providerStatus") {
    saveSettings({ providerStatus: value });
    if (value) void refreshProviderStatus();
    else statusReadings = {};
    notify();
    return refreshSummary();
  }
  if (name.startsWith("source:")) {
    const id = name.slice(7);
    if (!(id in DEFAULTS.sources)) throw new Error("Unknown source.");
    saveSettings({ sources: { ...settings.sources, [id]: value } });
    if (value) void importNow();
  } else if (["openAtLogin", "trayTitle", "autoPrices", "relayPaused", "checkUpdates", "codexCheck", "surveyDismissed"].includes(name)) {
    const extra = name === "trayTitle" ? { trayTitleMode: value ? "cost" : "off" } : {};
    saveSettings({ [name]: value, ...extra });
    if (name === "openAtLogin" && settings.onboarded) applyLoginItem();
    if (name === "autoPrices" && value) void refreshPrices(false);
    if (name === "checkUpdates") saveSettings(value ? { updatesCheckedAt: 0 } : { latestRelease: null });
    if (name === "checkUpdates" && value) void checkForUpdate();
    if (name === "relayPaused") capped.clear();
    if (name === "codexCheck" && value) void runCodexCheck();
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
  settings.serverSyncEvery = serverSyncPace(settings.serverSyncEvery);
  serverSync = createServerSyncSchedule({
    pace: settings.serverSyncEvery, copy: copyServer, getServer: serverForSync, onChange: notify,
    onError: () => console.error("A server sync result could not be saved or read."),
  });
  if (settings.digestAuto === true && typeof settings.digestFolder === "string" && settings.digestFolder) {
    pendingDigest = { folder: settings.digestFolder, now: new Date() };
  }
  // A quit during a sync of a removed server leaves its mirror behind, so mirrors no saved server owns are deleted.
  try {
    for (const name of readdirSync(remoteDir())) {
      try {
        if (settings.servers.some(server => server.id === name)) remote.recover(join(remoteDir(), name));
        else remote.removeMirror(remoteDir(), name);
      } catch { /* Kept, and never read until recovery succeeds. */ }
    }
  } catch { /* No server was ever added. */ }
  // Settings from 1.0.5 have no first-run time, so the week before the survey prompt starts at the upgrade.
  if (!settings.firstRunAt) saveSettings({ firstRunAt: Date.now() });
  if (!settings.deviceId) saveSettings({ deviceId: randomUUID() });
  // Set before the first window so its first frame already has the chosen theme.
  nativeTheme.themeSource = THEMES.includes(settings.theme) ? settings.theme : "system";
  // The macOS glass sidebar needs a clear window: a solid background would cover it until the next restart.
  const glass = process.platform === "darwin" && !nativeTheme.prefersReducedTransparency;
  nativeTheme.on("updated", () => { if (!glass && window && !window.isDestroyed()) window.setBackgroundColor(background()); });
  secrets = openSecrets(join(directory, "secrets.json"));
  const ledgerPath = join(directory, "usage.sqlite");
  ledger = openLedger(ledgerPath);
  ledgerSnapshots = createLedgerSnapshots(ledgerPath);
  loadPrices();
  // An upgraded 1.0.3 ledger or an app version change reprices stored calls once, so new bundled prices apply.
  const fullReprice = ledger.needsReprice() || settings.pricedBy !== version;
  usePrices(fullReprice ? null : []);
  if (fullReprice) saveSettings({ pricedBy: version });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    // The Mac File menu holds Close Window, so Cmd+W closes the window as in every other Mac app.
    ...(process.platform === "darwin" ? [{ role: "appMenu" }, { role: "fileMenu" }] : []),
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
    relay.on("recordError", error => {
      errorLog.write("saving usage", error);
      ledgerIssue = "The app could not save recent usage. Check free disk space and permissions.";
      notify();
    });
  } catch (error) {
    errorLog.write("relay", error);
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
  handler("set-phone-view", async (enabled, address) => {
    if (typeof enabled !== "boolean" || (enabled && typeof address !== "string") || phoneChanging) throw new Error("Invalid phone view request.");
    phoneChanging = true;
    try {
      if (enabled && !phoneView) {
        const local = phone.localInterfaces(networkInterfaces()).find(item => JSON.stringify([item.name, item.address, item.netmask]) === address);
        if (!local) throw new Error("Select an available private local network.");
        phoneView = { ...await phone.start({ address: local.address, netmask: local.netmask, data: () => {
          const db = query.open(directory);
          try { return phone.pageData(db); }
          finally { db.close(); }
        } }), address };
      } else if (!enabled && phoneView) {
        const current = phoneView;
        phoneView = null;
        await new Promise((resolve, reject) => {
          current.server.close(error => error ? reject(error) : resolve());
          current.server.closeAllConnections();
        });
      }
      notify();
    } finally { phoneChanging = false; }
  });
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
    saveSettings({ onboarded: true, ...(!isNewer("2.3.0", version) ? { whatsNewSeen: "2.3.0" } : {}) });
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
  handler("set-spend-warning", (on, id, amount) => {
    if (typeof on !== "boolean") throw new Error("Unknown warning choice.");
    const home = bridgeHome(id);
    const options = { claudeDir: home.dir, dataDir: directory, amount, executable: spendWarning.executablePath(process.env, process.execPath), script: join(__dirname, "spend-guard.cjs") };
    if (on && !statusline.status(options).installed) throw new Error("Turn on the limits line for this folder first.");
    const result = on ? spendWarning.install(options) : spendWarning.uninstall(options);
    warningRepairErrors.delete(home.dir);
    notify();
    return result;
  });
  handler("delete-spend-warning-readings", async id => {
    const { dir } = bridgeHome(id);
    const approvedFolder = spendWarning.folderKey(dir);
    const { response } = await dialog.showMessageBox(window, {
      type: "warning", buttons: ["Cancel", "Delete readings"], defaultId: 0, cancelId: 0,
      message: "Delete session warning readings?",
      detail: `This deletes saved readings and notice markers for ${dir}. An enabled warning can collect new readings.`,
    });
    if (response !== 1) return false;
    spendWarning.deleteReadings({ claudeDir: bridgeHome(id).dir, dataDir: directory }, approvedFolder);
    notify();
    return true;
  });
  handler("show-data-folder", () => shell.openPath(directory).then(() => undefined));
  handler("show-error-log", () => {
    const file = errorLog.file();
    if (!file) throw new Error("There is no error log.");
    shell.showItemInFolder(file);
  });
  handler("delete-error-log", () => errorLog.remove());
  // The person asked for this in the window: it changes Claude Code's own settings, with a backup and an undo.
  handler("set-statusline", (on, id) => {
    if (typeof on !== "boolean") throw new Error("Unknown statusline choice.");
    // Only that folder's settings.json changes.
    const options = { claudeDir: bridgeHome(id).dir, dataDir: directory, platform: process.platform };
    const result = on ? statusline.install(options) : spendWarning.uninstallBridge(options);
    refreshSummary();
    notify();
    // The module reports a refused change instead of throwing, so the window must not show it as done.
    if (result.error) throw new Error(result.error);
    return result;
  });
  handler("set-codex-folder-check", (on, id) => {
    if (typeof on !== "boolean" || typeof id !== "string") throw new Error("Unknown folder choice.");
    const home = homes.find(item => item.kind === "codex" && !item.isDefault && item.added && item.id === id);
    const folder = home && settings.extraFolders.find(item => item.source === "codex" && resolve(item.path) === home.dir);
    if (!folder) throw new Error("Unknown folder.");
    const identity = on ? codexFolderIdentity(folder.path) : null;
    if (on && !identity) throw new Error("The folder is not available.");
    if (on && folder.codexCheck === true && !sameCodexFolder(folder)) stopExtraCodexCheck(folder.id);
    if (!on) { stopExtraCodexCheck(folder.id); revokeExtraCodexCheck(folder); }
    const choice = { ...folder, codexCheck: on, codexCheckIdentity: identity,
      codexCheckSeat: on && folder.codexCheck === true ? folder.codexCheckSeat ?? null : null,
      codexCheckBlocked: on && folder.codexCheck === true && folder.codexCheckBlocked === true,
      codexCheckError: on && folder.codexCheck === true ? folder.codexCheckError ?? null : null };
    saveSettings({ extraFolders: settings.extraFolders.map(item => item.id === folder.id ? choice : item) });
    if (on) runExtraCodexCheck(choice);
    notify();
  });
  handler("add-folder", async (source, label) => {
    if (!FOLDER_SOURCES.has(source)) throw new Error("This source does not take extra folders.");
    const name = typeof label === "string" ? label.trim() : "";
    if (!name || name.length > 40) throw new Error("Give the folder a short name, up to 40 characters.");
    // The name is the account its calls are grouped under, so two folders of one tool cannot share it.
    if (settings.extraFolders.some(folder => folder.source === source && folder.label.toLowerCase() === name.toLowerCase())) {
      throw new Error("Another folder for this tool already has that name.");
    }
    if (settings.servers.some(server => remote.labelOf(server).toLowerCase() === name.toLowerCase())) throw new Error("A server already has that name.");
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      title: "Choose the folder", properties: ["openDirectory", "showHiddenFiles"],
    });
    if (canceled || !filePaths?.[0]) return null;
    // A folder already read, a default one included, would add an account that never gets calls. A folder only offered
    // is not read yet, so it can still be added here under another name.
    // A Gemini CLI folder may be picked as the folder that holds .gemini or as .gemini itself, which are one folder.
    const kind = Object.keys(HOME_SOURCES).find(kind => HOME_SOURCES[kind] === source);
    const real = dir => realDir(kind ? dataDir(kind, resolve(dir)) : dir);
    const picked = real(filePaths[0]);
    const roots = [...settings.extraFolders.filter(folder => folder.source === source).map(folder => folder.path),
      ...homes.filter(home => home.added && HOME_SOURCES[home.kind] === source).map(home => home.dir),
      ...(importSummary?.sources.find(found => found.id === source)?.roots ?? [])];
    if (roots.some(root => real(root) === picked)) throw new Error("That folder is already read.");
    const folder = { id: randomUUID(), source, path: filePaths[0], label: name };
    saveSettings({ extraFolders: [...settings.extraFolders, folder] });
    readAccounts();
    void importNow();
    notify();
    return folder;
  });
  // A folder findHomes offered is added in one click under its own label, with no dialog to pick it again.
  handler("add-home", (tool, id) => {
    const home = knownHome(tool, id);
    const source = HOME_SOURCES[tool];
    if (home.added || settings.extraFolders.some(folder => folder.source === source && folder.path === home.dir)) return null;
    const taken = name => settings.extraFolders.some(folder => folder.source === source && folder.label.toLowerCase() === name.toLowerCase())
      || settings.servers.some(server => remote.labelOf(server).toLowerCase() === name.toLowerCase());
    let label = home.label.slice(0, 36);
    for (let n = 2; taken(label); n++) label = `${home.label.slice(0, 36)} ${n}`;
    const folder = { id: randomUUID(), source, path: home.dir, label };
    saveSettings({ extraFolders: [...settings.extraFolders, folder] });
    readAccounts();
    void importNow();
    notify();
    return folder;
  });
  handler("remove-folder", id => {
    const folder = settings.extraFolders.find(item => item.id === id && item.source === "codex");
    stopExtraCodexCheck(id);
    if (folder) revokeExtraCodexCheck(folder);
    saveSettings({ extraFolders: settings.extraFolders.filter(folder => folder.id !== id) });
    readAccounts();
    notify();
  });
  // Only the path comes back. The key file itself is never opened. add-server takes no other path than the last one
  // chosen here, so the window cannot point ssh or stat at a file the person never picked.
  let chosenKey = null;
  handler("choose-key-file", async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      title: "Choose the key file", defaultPath: app.getPath("home"), properties: ["openFile", "showHiddenFiles"],
    });
    if (canceled || !filePaths?.[0]) return null;
    chosenKey = filePaths[0];
    return chosenKey;
  });
  // The host and key are checked here, where the window's text arrives, and again where the ssh arguments are built.
  // The server is saved only after a test login works. A failed test saves nothing and comes back with its steps.
  handler("add-server", async (value, keyValue) => {
    const typed = typeof value === "string" ? value.trim() : "";
    let host;
    // A name ssh cannot take, such as host:port, is a failed test with its steps, not a handler error.
    try { host = remote.checkHost(typed); } catch (error) { return { error: error.message, steps: remote.steps(error.message, { host: typed }) }; }
    if (keyValue && keyValue !== chosenKey) throw new Error("Choose the key file again. It must be a file that exists on this computer.");
    const key = remote.checkKey(keyValue);
    const free = () => {
      if (settings.servers.some(server => server.host === host)) throw new Error("That server is already added.");
      // A run from before a removal would save its sync time onto the new entry, and later syncs would skip what it deleted.
      if (serverSync.has(remote.hostId(host))) throw new Error("That server is still finishing its last sync. Try again in a minute.");
      if (settings.servers.length >= 20) throw new Error("Remove a server before you add another.");
      // The host is the name its calls are grouped under, as a folder's name is.
      if (settings.extraFolders.some(folder => folder.label.toLowerCase() === host.toLowerCase())) throw new Error("A folder already has that name. Use another ssh alias.");
    };
    free();
    try {
      await remote.probe({ host, key, signal: quitting.signal });
    } catch (error) {
      errorLog.write("server test", error, [host]);
      return { error: error.message, steps: withLoginNameHelp(remote.steps(error.message, { host, key }), host) };
    }
    // Another test of the same host may have finished first.
    free();
    const server = { id: remote.hostId(host), host, ...(key ? { key } : {}), syncedAt: null, lastAt: null, error: null, files: 0 };
    saveSettings({ servers: [...settings.servers, server] });
    serverSync.runInBackground(server.id);
    return { id: server.id, host };
  });
  handler("sync-server", id => {
    if (!serverForSync(id)) throw new Error("Unknown server.");
    return serverSync.request(id);
  });
  // Deletes the copy of the server's logs. Calls already counted stay, as with a removed folder. A sync still running
  // finds the server gone when it ends and clears what it wrote.
  handler("remove-server", id => {
    if (!settings.servers.some(server => server.id === id)) throw new Error("Unknown server.");
    saveSettings({ servers: settings.servers.filter(server => server.id !== id) });
    serverSync.remove(id);
    remote.removeMirror(remoteDir(), id);
    notify();
  });
  handler("set-thresholds", levels => {
    if (!Array.isArray(levels) || levels.length > 6 || !levels.every(level => Number.isInteger(level) && level >= 1 && level <= 100)) {
      throw new Error("Choose alert levels between 1% and 100%.");
    }
    saveSettings({ alertThresholds: [...new Set(levels)].sort((a, b) => a - b) });
    notify();
  });
  handler("check-codex-now", async () => {
    if (!settings.codexCheck) throw new Error("Turn on the Codex check first.");
    const result = await runCodexCheck();
    return { enabled: settings.codexCheck, ...codexCheck, ...result };
  });
  // Only text for the person to run. Nothing here starts a tool or touches a login.
  // The session is the newest of the folder being left, found among its own files, never one the window names.
  handler("switch-command", input => {
    const { tool, fromId, toId } = fields(input);
    const leaving = knownHome(tool, fromId);
    const to = knownHome(tool, toId);
    if (leaving.dir === to.dir) throw new Error("Choose two different folders.");
    const session = switcher.latestSession({ tool, dir: leaving.dir });
    if (!session) return { session: null };
    const seats = ledger.seats();
    const seatOf = dir => {
      const seat = seats.find(seat => seat.seat === homeSeats.get(dir)?.seat);
      return seat ? { orgId: seat.seat, orgType: seat.orgType, name: seat.orgName ?? seat.label } : null;
    };
    const from = seatOf(leaving.dir);
    const target = seatOf(to.dir);
    const command = shell => switcher.resumeCommand({ tool, targetDir: to.dir, sessionId: session.id, shell });
    const crosses = switcher.crossesBoundary(from, target);
    return { session, posix: command("posix"), powershell: command("powershell"), crosses, notes: [
      ...(!crosses ? [] : from?.name && target?.name
        ? [`This moves the session from ${from.name} to ${target.name}. Check that the work may go there.`]
        : ["Usage Harbor cannot tell whether both folders use the same account, so treat this as a move to another account."]),
      "The target folder needs its own copy of the session before the command can resume it.",
      // Claude Code and Gemini CLI look a session up under the folder they are started in.
      ...(tool === "claude" || tool === "gemini" ? ["Run the command from the project's folder."] : []),
      // With this set Gemini CLI keeps one login in the system keychain for every folder (see switch.cjs).
      ...(tool === "gemini" ? ["If GEMINI_FORCE_ENCRYPTED_FILE_STORAGE is set to true, Gemini CLI keeps one login for every folder, so the command does not change the account."] : []),
    ] };
  });
  // Copies one session file between two known homes. The window calls this only from the person's own click.
  handler("copy-session", input => {
    const { tool, fromId, toId, sessionId } = fields(input);
    const from = knownHome(tool, fromId);
    const to = knownHome(tool, toId);
    if (from.dir === to.dir) throw new Error("Choose two different folders.");
    const result = switcher.copySession({ tool, fromDir: from.dir, toDir: to.dir, sessionId });
    // The Codex reader leaves the copied bytes' limit readings to the account they came from.
    if (tool === "codex" && result.bytes) saveSettings({ copiedSessions: switcher.noteCopy(settings.copiedSessions, result) });
    return result;
  });
  // Built when the window asks for one project, never on the refresh path, because it reads 30 days of calls.
  handler("project-plan", project => {
    if (typeof project !== "string" || !project || project.length > 512) throw new Error("Unknown project.");
    const now = Date.now();
    const opts = { ...ledger.plannerRows(new Date(now - PLAN_DAYS * 86400000).toISOString()), project, prices: catalog.models, now, timeZone,
      locale: app.getLocale() || undefined };
    const byModel = new Map();
    let totalCost = 0;
    let mainCost = 0;
    let subagentCost = 0;
    // The cards plan for the default account, but the model mix and agent totals count every account, as the branch costs do.
    for (const call of ledger.plannerRows(new Date(now - PLAN_DAYS * 86400000).toISOString(), true).calls) {
      if (call.project !== project) continue;
      const cost = call.cost ?? 0;
      totalCost += cost;
      if (call.agent === "subagent") subagentCost += cost;
      else if (call.agent != null) mainCost += cost;
      if (!call.model) continue;
      const key = `${call.source ?? ""}\n${call.model}`;
      const entry = byModel.get(key) ?? byModel.set(key, { model: call.model, source: call.source, calls: 0, cost: 0, unpriced: 0 }).get(key);
      if (call.granularity !== "session") entry.calls++;
      entry.cost += cost;
      if (call.cost == null && call.input != null) entry.unpriced++;
    }
    const models = [...byModel.values()]
      .sort((a, b) => b.cost - a.cost || b.calls - a.calls)
      .slice(0, 6)
      .map(m => ({ ...m, share: totalCost > 0 ? m.cost / totalCost : 0 }));
    return { cards: [planner.planHeadroom, planner.runway, planner.modelMix, planner.handoff, planner.cacheWaste]
      .map(card => card(opts)).filter(Boolean), pick: planner.autoPick(opts), models,
      subagentSummary: { mainCost, subagentCost },
      branches: ledger.branchCosts(project, new Date(now - PLAN_DAYS * 86400000).toISOString(), new Date(now).toISOString(), true) };
  });
  // The Suggestions tab asks when it opens and again while it stays open, never on the refresh path. Local rows only.
  // Working them out reads 30 days of calls, so the answer is kept until the ledger, the prices, the alert marks, the
  // Codex check or the folders change, or a window in it resets or goes stale.
  handler("suggestions", () => {
    const now = Date.now();
    const key = [ledger.changes(), catalog, settings.alertThresholds, settings.codexCheck, settings.adviceLevel, homes];
    if (suggestionsKept && now < suggestionsKept.value.until && key.every((part, i) => part === suggestionsKept.key[i])) return suggestionsKept.value;
    const rows = ledger.plannerRows(new Date(now - PLAN_DAYS * 86400000).toISOString(), true);
    const value = planner.suggestions({ ...rows,
      seats: plannerSeats(ledger.limits(new Date(now))), mark: settings.alertThresholds[0] ?? DEFAULTS.alertThresholds[0],
      prices: catalog.models, now, timeZone, locale: app.getLocale() || undefined,
      resets: { codex: ledger.resetCredits("codex") }, checking: Boolean(settings.codexCheck) });
    value.logAdvice = logAdvice(rows.calls, catalog.models, now, settings.adviceLevel, pricing.createPricer({ catalog, overrides: ledger.prices() }));
    // The 14-day evidence window changes even when the ledger does not.
    for (const row of rows.calls) {
      const at = Date.parse(row.at);
      if (Number.isFinite(at)) {
        const changes = at > now ? at : at + 14 * 86400000 + 1;
        if (changes > now) value.until = Math.min(value.until, changes);
      }
    }
    suggestionsKept = { key, value };
    return value;
  });
  handler("model-comparison", days => require("./model-compare.cjs").comparisonForUi(days, ledger, catalog, Date.now(),
    validCompareModels(settings.compareModels) ? settings.compareModels : []));
  // The Resource Planner's cards ask when the page opens or a button is pressed, never on the refresh path. Only run-check
  // is asked again there, while its answer shows, as spend and limits change under it.
  const plannerPrices = () => ({ price: pricing.createPricer({ catalog, overrides: ledger.prices() }), catalog });
  const plannerUsual = () => usualTool(ledger.plannerRows(new Date(Date.now() - PLAN_DAYS * 86400000).toISOString(), true).calls, plannerPrices().price);
  // The usual session as the window has it. New calls can change it while the page stays open.
  let givenStart = null;
  handler("estimate-start", () => {
    const usual = plannerUsual();
    givenStart = usual?.start ?? null;
    return { days: PLAN_DAYS, tool: usual?.tool ?? null, start: usual?.start ?? null };
  });
  handler("estimate-run", request => estimate(request, plannerPrices()));
  // The estimate and the subagents' share are worked out here, so the window never sends a dollar figure or a cap.
  // edited is the window's word that the person changed the form, even when the numbers came back to the same.
  handler("run-check", (request, target, edited) => runCheck(estimate(request, plannerPrices()), target, ledger,
    { request, start: edited ? null : givenStart, relayOff: settings.relayPaused ? "The relay is paused, so it refuses calls. Turn it back on in Budgets." : relayError }));
  handler("workload-start", () => {
    const usual = plannerUsual();
    return { days: PLAN_DAYS, tool: usual?.tool ?? null, start: usual && startingStages(usual.rows, plannerPrices()) };
  });
  handler("workload-run", input => {
    const { stages, times } = fields(input);
    return forecast(stages, { ...plannerPrices(), times });
  });
  handler("what-if", (days, change) => require("./what-if.cjs").whatIf(days, ledger, catalog, change));
  // Only the fixed documentation addresses open, whatever the window passes.
  handler("open-source", url => {
    if (!ROLE_PAGES.has(url) && url !== `${homepage}#editor-add-ons`) throw new Error("Unknown page.");
    return shell.openExternal(url);
  });
  // A fixed address that takes nothing from the window. Opening the form once retires the prompt for good.
  handler("open-survey", async () => {
    await shell.openExternal(SURVEY);
    saveSettings({ surveyDismissed: true });
    notify();
  });
  handler("open-release-notes", () => openUpdate(false));
  handler("open-release", () => openUpdate());
  handler("install-update", () => installUpdate());
  handler("check-updates-now", () => checkForUpdate(0, { force: true }));
  handler("session-detail", (sessionId, source) => ledger.sessionDetail(sessionId, source));
  handler("export-weekly-digest", async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      defaultPath: join(app.getPath("downloads"), exporter.weeklyDigestFilename()),
      filters: [{ name: "Markdown", extensions: ["md"] }, { name: "HTML", extensions: ["html"] }],
      properties: ["showOverwriteConfirmation"],
    });
    if (canceled || !filePath) return null;
    const db = require("./query.cjs").open(directory);
    try {
      const html = filePath.toLowerCase().endsWith(".html");
      writeFileSync(filePath, exporter.finalizeWeeklyDigest(exporter.weeklyDigest(db, { html, accounts: require("./server-report.cjs").readReportAccounts(directory) }), { html }), "utf8");
    } finally { db.close(); }
    return filePath;
  });
  handler("set-digest-auto", async value => {
    if (typeof value !== "boolean") throw new Error("Unknown digest setting.");
    if (!value) {
      saveSettings({ digestAuto: false, digestFolder: null });
      pendingDigest = null;
      digestError = null;
      notify();
      return false;
    }
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      title: "Choose a folder for weekly digests", properties: ["openDirectory", "createDirectory"],
    });
    if (canceled || !filePaths?.[0]) return false;
    saveSettings({ digestAuto: true, digestFolder: filePaths[0] });
    if (pendingDigest && pendingDigest.folder !== filePaths[0]) pendingDigest = null;
    digestError = null;
    notify();
    return true;
  });
  handler("export-summary", async (format = "markdown", span = 30, save = true) => {
    const kind = format === "json" ? "json" : "markdown";
    const days = RANGES.includes(span) ? span : 30;
    const report = ledger.report({ now: new Date(), days, timeZone });
    const text = kind === "json" ? exporter.formatJsonSummary(report) : exporter.formatMarkdownSummary(report);
    if (save === false) return { text };
    const ext = kind === "json" ? "json" : "md";
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      defaultPath: join(app.getPath("downloads"), `usage-harbor-summary.${ext}`),
      filters: [{ name: kind === "json" ? "JSON" : "Markdown", extensions: [ext] }],
    });
    if (canceled || !filePath) return { filePath: null, text };
    writeFileSync(filePath, text, "utf8");
    return { filePath, text };
  });
  handler("set-sync-folder", async value => {
    if (value === null) {
      saveSettings({ syncFolder: null });
      syncStatus = null;
      notify();
      return { syncFolder: null, sync: null };
    }
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      title: "Choose a folder to sync usage summaries", properties: ["openDirectory", "createDirectory"],
    });
    if (canceled || !filePaths?.[0]) return null;
    saveSettings({ syncFolder: filePaths[0] });
    const syncResult = syncFolderNow();
    return { syncFolder: filePaths[0], sync: syncResult };
  });
  handler("sync-folder-now", () => syncFolderNow());

  if (keepsRunning) {
    try {
      tray = createTray({
        open: showWindow,
        // With Update and restart on offer the menu item starts it and shows the window, where its progress and any
        // error appear. Otherwise it opens the download.
        openUpdate: () => {
          if (updater.isScoop(process.platform, process.execPath)) return showWindow();
          if (!(settings.latestRelease?.sums && canRestart())) return void openUpdate().catch(() => {});
          showWindow();
          void installUpdate().catch(() => {});
        },
        toggleRelay: () => setSetting("relayPaused", !settings.relayPaused),
        importNow,
        checkUpdates: () => void checkForUpdate(0, { force: true }).then(res => {
          if (res?.update) showWindow();
          else if (res?.checked && res.upToDate) tell("Usage Harbor is up to date", `You are running Usage Harbor ${version}.`);
          else if (res?.error) tell("Update check failed", res.error);
        }),
        quit: () => app.quit(),
      });
    } catch { /* The app still works from its window without a tray icon. */ }
  }
  readAccounts();
  for (const home of homes.filter(home => home.kind === "claude")) {
    try { spendWarning.refresh({ claudeDir: home.dir, dataDir: directory, executable: spendWarning.executablePath(process.env, process.execPath), script: join(__dirname, "spend-guard.cjs") }); }
    catch (error) { errorLog.write("session warning", error); warningRepairErrors.set(home.dir, `Warning launcher repair failed: ${error.message}`); }
  }
  // Statusline readings used to go to the default folder's seat whichever folder's session sent them. With more than
  // one Claude folder there is no telling whose the saved ones were, so they go once and the next session sends fresh ones.
  if (!settings.limitsByFolder) {
    if (homes.filter(home => home.kind === "claude").length > 1) ledger.forgetStatusline(defaultClaudeSeat());
    saveSettings({ limitsByFolder: true });
  }
  // showWindow reads them too, but the app can start hidden at login.
  readClaudeLimits();
  refreshSummary();
  if (!settings.onboarded || !openedAtLogin()) showWindow();
  void importNow();
  serverSync.start(settings.servers.map(server => server.id));
  void refreshProviderStatus();
  setInterval(() => void refreshProviderStatus(), 60000).unref();
  setInterval(readClaudeLimits, CLAUDE_LIMITS_EVERY).unref();
  scheduleCodexChecks();
  setInterval(importChanged, QUICK_EVERY).unref();
  setInterval(() => void importNow(), FULL_EVERY).unref();
  // refreshPrices and checkForUpdate record their own failures, so these runs need no handler.
  void refreshPrices(false);
  setInterval(() => void refreshPrices(false), 3600000).unref();
  void checkForUpdate(UPDATES_SOON);
  setInterval(() => void checkForUpdate(), UPDATES_SOON).unref();
  powerMonitor?.on("resume", () => { void checkForUpdate(UPDATES_SOON); scheduleCodexChecks(); });
  powerMonitor?.on("on-ac", scheduleCodexChecks);
  powerMonitor?.on("on-battery", scheduleCodexChecks);
  // Clears what an earlier update left behind once it is over an hour old.
  const plan = canRestart();
  void updater.sweep([tmpdir(), ...(plan?.kind === "mac" ? [dirname(plan.bundle)] : [])], process.execPath).catch(() => {});
  // The Mac swap leaves this file when the new app could not take the old one's place, so the banner can say why.
  if (existsSync(join(directory, updater.FAILED))) {
    updateError = "The new version could not take the old one's place. If macOS said Usage Harbor was prevented from modifying apps, "
      + "allow it in System Settings under Privacy & Security, App Management";
    errorLog.write("update", updateError);
    try { rmSync(join(directory, updater.FAILED), { force: true }); } catch {}
  }
  setInterval(refreshSummary, 60000).unref();
}

// Windows shows notifications only for the app ID on the Start Menu shortcut, which the installer sets to appId in
// electron-builder.yml. A Store install takes its ID from the package instead.
if (process.platform === "win32" && !process.windowsStore) app.setAppUserModelId("com.usageharbor.desktop");

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", showWindow);
  app.on("activate", showWindow);
  // The monitor only watches, so Electron still shows its own dialog. Electron prints a warning for a promise nobody
  // caught and carries on. A listener for the rejection itself would silence that warning, so the warning is read instead.
  // Tests load this file many times in one process, and one pair of listeners is enough.
  if (!process.listenerCount("uncaughtExceptionMonitor")) {
    process.on("uncaughtExceptionMonitor", error => errorLog.crash("uncaught error", error));
    process.on("warning", warning => {
      if (warning.name === "UnhandledPromiseRejectionWarning" && !warning.message.startsWith("Unhandled promise rejection. ")) errorLog.crash("uncaught promise", warning.message);
    });
  }
  app.whenReady().then(initialize).catch(error => {
    errorLog.write("start", error);
    dialog.showErrorBox("Usage Harbor could not start", "Check access to the app data folder and reopen Usage Harbor.");
    app.quit();
  });
  // Closing destroys the window to free its renderer. The tray keeps the app running and showWindow builds a new one.
  app.on("window-all-closed", () => { if (!keepsRunning) app.quit(); });
  app.on("will-quit", () => {
    serverSync?.close();
    quitting.abort();
    clearTimeout(codexTimer);
    clearTimeout(notice);
    clearTimeout(summaryNotice);
    for (const watcher of watchers.values()) watcher.close();
    phoneView?.server.close();
    phoneView?.server.closeAllConnections();
    relay?.close();
    relay?.closeAllConnections();
    tray?.destroy();
    void ledgerSnapshots?.close();
    // Closing the database flushes its write-ahead log and frees the file, which Windows needs before it can be removed.
    ledger?.close();
  });
}

module.exports = { countsAsChange, readClaudeLimits, readStatusline };
