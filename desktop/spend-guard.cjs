"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const bridge = require("./statusline.cjs");
const readings = require("./spend-readings.cjs");
for (const [name, helper] of Object.entries(bridge.status.helpers)) bridge[name] ??= helper;
const MARKER = "usage-harbor-spend-warning";
const hash = value => createHash("sha256").update(value).digest("hex");
const valid = value => typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1000000;
const folderKey = folder => hash(bridge.realPath(path.join(folder, "settings.json")));
const atomic = bridge.writeAtomic;
const REPAIR = "The saved warning is missing or damaged, so it cannot warn. Turn it off to clean it up, then turn it on again.";
const RETRY_REPAIR = "The saved warning is missing or damaged, so it cannot warn. Select Retry cleanup, then turn it on again.";
// Reads a small JSON file of ours without ever blocking: only a regular file is opened, with no link followed, and
// the file opened must be the one checked. Anything else throws. A missing file is null.
function readWarningFile(file, limit = 1024) {
  let entry;
  try { entry = fs.lstatSync(file); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const damaged = "A Usage Harbor warning file is damaged. Turn the warning off to clean it up, then turn it on again.";
  if (!entry.isFile()) throw new Error(damaged);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino || stat.size > limit) throw new Error(damaged);
    const buffer = Buffer.alloc(limit + 1);
    const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
    if (length > limit) throw new Error(damaged);
    try { return JSON.parse(buffer.toString("utf8", 0, length)); } catch { throw new Error(damaged); }
  } finally { fs.closeSync(fd); }
}
// The same for callers that treat an unreadable file as an absent one.
const readQuiet = (file, limit) => { try { return readWarningFile(file, limit); } catch { return null; } };
// The hook's config path comes from the command line, so only an absolute, already resolved path to a
// spend-warning/<64 hex>.json file is used, rebuilt from its checked parts. Anything else is null.
function configPath(file) {
  if (typeof file !== "string" || !path.isAbsolute(file) || path.resolve(file) !== file) return null;
  const dir = path.dirname(file);
  const name = path.basename(file);
  if (path.basename(dir) !== "spend-warning" || !/^[a-f0-9]{64}\.json$/.test(name)) return null;
  return path.join(dir, name);
}
function readConfig(argument) {
  const file = configPath(argument);
  if (!file) return null;
  const dir = path.dirname(file);
  const name = path.basename(file);
  try {
    const config = readWarningFile(file, 16384);
    if (!config || typeof config.dataDir !== "string" || path.resolve(config.dataDir) !== dir ||
      typeof config.settingsFile !== "string" || !path.isAbsolute(config.settingsFile) ||
      path.basename(config.settingsFile) !== "settings.json" || config.folder !== name.slice(0, -5) ||
      folderKey(path.dirname(config.settingsFile)) !== config.folder) return null;
    return config;
  } catch { return null; }
}
const marked = command => typeof command === "string" && new RegExp(` # ${MARKER}(?: [a-f0-9]{32})?$`).test(command);
// A hooks value that is not an array is not ours, and must not throw while status, undo or a capture reads it.
const ours = item => Array.isArray(item?.hooks) && item.hooks.some(h => h?.type === "command" && marked(h.command));
const hasWarningHooks = settings => [settings.hooks?.PreToolUse, settings.hooks?.PostToolUse, settings.hooks?.PostToolUseFailure]
  .some(entries => Array.isArray(entries) && entries.some(ours));
function hasCommittedHooks(config) {
  if (typeof config.settingsFile !== "string") return false;
  const settings = bridge.readSettings(config.settingsFile).settings;
  const marker = ` # ${MARKER} ${config.generation}`;
  return [settings?.hooks?.PostToolUse, settings?.hooks?.PostToolUseFailure].some(entries => Array.isArray(entries) && entries.some(item =>
    Array.isArray(item?.hooks) && item.hooks.some(h => h?.type === "command" && typeof h.command === "string" && h.command.endsWith(marker))));
}
const withoutOurs = entries => entries.flatMap(item => {
  if (!ours(item)) return [item];
  const kept = item.hooks.filter(h => !(h?.type === "command" && marked(h.command)));
  if (!kept.length) return [];
  item.hooks = kept;
  return [item];
});
// Folders that link to one settings file share one config, so the backup the first of them made is named there.
// It is only ever deleted, and only under its own file name. Undo restores from this folder's own backup path.
const kept = config => typeof config?.backup === "string" && path.isAbsolute(config.backup) && path.basename(config.backup) === `settings.json.${MARKER}-backup` ? config.backup : null;
function paths({ claudeDir, dataDir }) {
  const settings = path.join(claudeDir, "settings.json");
  const dir = path.join(dataDir, "spend-warning");
  const id = folderKey(claudeDir);
  return { settings, dir, id, launcher: path.join(dir, `${MARKER}-${id}.ps1`), capture: path.join(dir, `capture-${id.slice(0, 12)}`), config: path.join(dir, `${id}.json`), backup: `${settings}.${MARKER}-backup` };
}
function status(options) {
  const p = paths(options);
  const result = bridge.readSettings(p.settings);
  const hasReadings = readings.hasReadings(p);
  if (result.error) return { installed: false, amount: null, error: result.error, hasReadings };
  const hooked = hasWarningHooks(result.settings);
  let config = null;
  let unreadable = null;
  try { config = readWarningFile(p.config, 16384); } catch { unreadable = REPAIR; }
  // Hooks without a config the hook itself accepts cannot warn, so they are reported for repair, and Turn off still
  // removes them.
  if ((hooked || config !== null) && !unreadable) try { validateInstalledConfig(readConfig(p.config)); } catch { unreadable = REPAIR; }
  // The hook runs the app from the paths saved at install. Once they stop resolving, it fails quietly, so it is not on.
  const moved = hooked && !unreadable && [config?.executable, config?.script].some(file => typeof file === "string" && !fs.existsSync(file));
  const installed = hooked && !moved;
  const cleanupPending = !installed && ([p.config, `${p.capture}.sh`, `${p.capture}.ps1`, p.launcher, p.backup, kept(config)].some(file => file && fs.existsSync(file)) ||
    readings.sets(p.dir, p.id).some(set => path.basename(set).startsWith("samples-")));
  return { installed, cleanupPending, moved, hasReadings, amount: unreadable ? null : config?.amount ?? null,
    error: unreadable ? (hooked ? REPAIR : RETRY_REPAIR) : moved ? "Usage Harbor moved or was updated since this warning was turned on, so its hook cannot run. Turn it on again to repair it." : null };
}
function snapshotFiles(files) {
  return files.map(file => {
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile()) throw new Error(`Cannot replace ${file}.`);
      return { file, data: bridge.readBackup(file, stat), mode: stat.mode & 0o777 };
    } catch (error) {
      if (error.code === "ENOENT") return { file, data: null };
      throw error;
    }
  });
}

function planLaunchers(p, executable, script, platform, samples) {
  const files = [];
  const escapedQuote = String.raw`'\''`;
  const quote = value => `'${value.replaceAll("'", escapedQuote)}'`;
  const ps = value => `'${value.replaceAll("'", "''")}'`;
  // The app starts only while a session has a notice pending, so most tool calls cost one shell test. The test runs in
  // sh, as a shell like zsh fails on a glob that matches nothing.
  let command = `sh -c 'for f in "$1"/*.pending; do [ ! -e "$f" ] || ELECTRON_RUN_AS_NODE=1 "$2" "$3" "$4" 2>/dev/null; break; done' sh ${quote(samples)} ${quote(executable)} ${quote(script)} ${quote(p.config)} || true`;
  if (platform === "win32") {
    const launcher = p.launcher.replaceAll("\\", "/");
    if (/["`$]/.test(launcher)) throw new Error("The data folder path cannot be quoted for the hook.");
    const pending = `Get-ChildItem -LiteralPath ${ps(samples)} -Filter '*.pending' -File -ErrorAction SilentlyContinue | Select-Object -First 1`;
    files.push([launcher, `if (-not (${pending})) { exit 0 }\n$env:ELECTRON_RUN_AS_NODE = '1'\ntry { & ${ps(executable)} ${ps(script)} ${ps(p.config)} } catch {}\nexit 0\n`]);
    command = `powershell -NoProfile -ExecutionPolicy Bypass -File "${launcher}"; exit 0`;
  }
  files.push([`${p.capture}.sh`, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 ${quote(executable)} ${quote(script)} --record ${quote(p.config)} 2>/dev/null\nexit 0\n`, 0o700]);
  files.push([`${p.capture}.ps1`, `$env:ELECTRON_RUN_AS_NODE = '1'\ntry { & ${ps(executable)} ${ps(script)} --record ${ps(p.config)} } catch {}\nexit 0\n`, 0o600]);
  return { command, files };
}

function addHooks(settings, hooks, state, command) {
  // The generation in the installed command proves that capture belongs to a committed setup.
  command += ` # ${MARKER} ${state.generation}`;
  const next = withoutOurs(hooks.PostToolUse ?? []);
  next.push({ hooks: [{ type: "command", command, async: true }] });
  const failed = withoutOurs(hooks.PostToolUseFailure ?? []);
  failed.push({ hooks: [{ type: "command", command, async: true }] });
  settings.hooks = { ...hooks, PostToolUse: next, PostToolUseFailure: failed };
  const legacy = hooks.PreToolUse ?? [];
  if (legacy.some(ours)) {
    const kept = withoutOurs(legacy);
    if (kept.length) settings.hooks.PreToolUse = kept;
    else delete settings.hooks.PreToolUse;
  }
}

function rollbackInstall(saved, p, state, resuming) {
  const errors = [];
  for (const item of saved) {
    try {
      if (item.data === null) fs.rmSync(item.file, { force: true });
      else atomic(item.file, item.data, item.mode);
    } catch (error) { errors.push(error.message); }
  }
  if (!resuming) {
    try {
      const samples = path.join(p.dir, `samples-${p.id}-${state.generation}`);
      if (fs.existsSync(samples)) fs.renameSync(samples, path.join(p.dir, `retired-${p.id}-${state.generation}`));
    } catch (error) { errors.push(error.message); }
  }
  return errors;
}

function validateHooks(settings) {
  if (settings.hooks !== undefined && (!settings.hooks || typeof settings.hooks !== "object" || Array.isArray(settings.hooks))) throw new Error("Hooks must be an object. Nothing was changed.");
  const hooks = settings.hooks ?? {};
  for (const event of ["PreToolUse", "PostToolUse", "PostToolUseFailure"]) {
    if (hooks[event] !== undefined && !Array.isArray(hooks[event])) throw new Error(`${event} hooks must be an array. Nothing was changed.`);
  }
  return hooks;
}

// Resuming from a config that lost its generation, digest or created flag would write a new backup over the
// original one and forget whether this install made the settings file. Such a config is refused instead.
function validateInstalledConfig(config) {
  if (!valid(config?.amount) || typeof config.created !== "boolean" || !/^[a-f0-9]{64}$/.test(config.wrote ?? "") || !/^[a-f0-9]{32}$/.test(config.generation ?? "")) {
    throw new Error(REPAIR);
  }
}

function prepareInstall(p, { settings, text }, options) {
  const { executable, script, platform = process.platform } = options;
  const hooks = validateHooks(settings);
  const resuming = [hooks.PostToolUse, hooks.PostToolUseFailure].some(entries => entries?.some(ours));
  const state = resuming ? readWarningFile(p.config, 16384)
    : { created: text === null, generation: randomUUID().replaceAll("-", ""), backup: p.backup };
  if (resuming) validateInstalledConfig(state);
  const samples = path.join(p.dir, `samples-${p.id}-${state.generation}`);
  const launchers = planLaunchers(p, executable, script, platform, samples);
  // Plan the warning against the exact settings the bridge refresh would leave.
  const refreshText = bridge.previewRefresh(options, { settings, text });
  const data = bridge.settingsText(settings, refreshText ?? text, () => addHooks(settings, hooks, state, launchers.command));
  return { data, launchers, refreshText, resuming, samples, state };
}

function install(options) {
  const { amount, executable, script } = options;
  if (!valid(amount)) throw new Error("Enter an amount greater than zero and no more than $1,000,000.");
  const p = paths(options);
  let source = bridge.readSettings(p.settings);
  if (source.error) throw new Error(source.error);
  const { data, launchers, refreshText, resuming, samples, state } = prepareInstall(p, source, options);
  if (refreshText !== null) {
    const refreshed = bridge.install(options);
    if (refreshed.error) throw new Error(refreshed.error);
    const current = bridge.readSettings(p.settings);
    if (current.error) throw new Error(current.error);
    if (current.text !== refreshText) throw new Error("Settings changed while saving. Try again.");
    source = current;
  }
  const { settings, text, identity } = source;
  const saved = snapshotFiles([p.config, `${p.capture}.sh`, `${p.capture}.ps1`, p.launcher, p.backup]);
  try {
    if (!resuming && text !== null) bridge.writeAtomic(p.backup, Buffer.from(text), 0o600);
    fs.mkdirSync(p.dir, { recursive: true });
    for (const file of launchers.files) atomic(...file);
    fs.mkdirSync(samples, { recursive: true, mode: 0o700 });
    // An update of an untouched install moves the digest along, so undo still restores the original bytes.
    // After an outside edit it stays behind, and undo removes only the hooks.
    if (!resuming || state.wrote === hash(text)) state.wrote = hash(data);
    atomic(p.config, JSON.stringify({ ...state, amount, executable, script, folder: p.id, dataDir: p.dir, settingsFile: p.settings }), 0o600);
    if (text === null) fs.mkdirSync(options.claudeDir, { recursive: true });
    bridge.saveSettings(p.settings, settings, text, data, identity);
  } catch (error) {
    const errors = rollbackInstall(saved, p, state, resuming);
    if (errors.length) throw new Error(`${error.message} Cleanup failed: ${errors.join(", ")}`);
    throw error;
  }
  return { installed: true, cleanupPending: false, amount, error: null };
}
function removeHooks(settings) {
  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) return false;
  let changed = false;
  for (const event of ["PreToolUse", "PostToolUse", "PostToolUseFailure"]) {
    const current = hooks[event];
    if (!Array.isArray(current) || !current.some(ours)) continue;
    const next = withoutOurs(current);
    if (next.length) hooks[event] = next;
    else delete hooks[event];
    changed = true;
  }
  if (changed && !Object.keys(hooks).length) delete settings.hooks;
  return changed;
}

function restoredText(p, settings, text, state) {
  if (state?.wrote === hash(text)) {
    if (state.created) return null;
    if (fs.existsSync(p.backup)) {
      const backup = bridge.readBackup(p.backup);
      let old;
      try { old = JSON.parse(backup.toString("utf8").replace(/^﻿/, "")); } catch {}
      if (old && !hasWarningHooks(old)) return backup;
    }
  }
  return bridge.settingsText(settings, text, () => removeHooks(settings));
}

function uninstall(options, alsoRemoveBridge = false) {
  const p = paths(options);
  const { settings, text, identity, error } = bridge.readSettings(p.settings);
  if (error) throw new Error(error);
  // An unreadable config does not stop an undo. With no config, only our hooks are removed from the settings.
  const config = readQuiet(p.config, 16384);
  const data = hasWarningHooks(settings) ? restoredText(p, settings, text, config) : undefined;
  if (alsoRemoveBridge) bridge.previewUninstall(options, data === undefined ? text : data);
  readings.retire(p, () => {
    if (data === null) bridge.removeSettings(p.settings, text, identity);
    else if (data !== undefined) bridge.saveSettings(p.settings, settings, text, data, identity);
  });
  fs.rmSync(p.config, { force: true });
  fs.rmSync(`${p.capture}.sh`, { force: true });
  fs.rmSync(`${p.capture}.ps1`, { force: true });
  fs.rmSync(p.launcher, { force: true });
  fs.rmSync(p.backup, { force: true });
  if (kept(config)) fs.rmSync(kept(config), { force: true });
  return status(options);
}
function record(dataDir, reading, generation) {
  const time = Date.parse(reading.at);
  if (!reading.folder || typeof reading.session !== "string" || !reading.session || reading.session.length > 512 || !Number.isFinite(reading.costUsd) || reading.costUsd < 0 || !Number.isFinite(time) || time < 0) return;
  const dir = path.join(dataDir, "spend-warning");
  const folder = folderKey(reading.folder);
  const config = readQuiet(path.join(dir, `${folder}.json`), 16384);
  if (!/^[a-f0-9]{32}$/.test(config?.generation ?? "") || typeof config.settingsFile !== "string") return;
  // A capture started under one opt-in must not write into a later one.
  if (generation !== undefined && generation !== config.generation) return;
  if (!hasCommittedHooks(config)) return;
  const samples = path.join(dir, `samples-${folder}-${config.generation}`);
  const prefix = `${hash(reading.session)}-`;
  const name = `${prefix}${String(time).padStart(16, "0")}-${randomUUID()}.json`;
  const names = fs.readdirSync(samples);
  readings.pruneOld(samples, names, time);
  const previous = names.filter(item => item.startsWith(prefix) && item.endsWith(".json") && item < name);
  atomic(path.join(samples, name), JSON.stringify({ at: reading.at, cost: reading.costUsd }), 0o600);
  for (const item of previous) fs.rmSync(path.join(samples, item), { force: true });
  // A session that ends right after crossing leaves its pending file. The post-tool hook prunes it.
  if (valid(config.amount) && reading.costUsd >= config.amount && !fs.existsSync(path.join(samples, `${prefix.slice(0, -1)}.${config.amount}.warned`))) {
    atomic(path.join(samples, `${prefix.slice(0, -1)}.pending`), "", 0o600);
  }
}
function warning(config, payload) {
  if (!config || !valid(config.amount) || typeof config.folder !== "string" || !/^[a-f0-9]{64}$/.test(config.folder) || typeof config.dataDir !== "string" || !/^[a-f0-9]{32}$/.test(config.generation ?? "") || typeof payload?.session_id !== "string" || !payload.session_id || payload.session_id.length > 512) return null;
  if (!hasCommittedHooks(config)) return null;
  const samples = path.join(config.dataDir, `samples-${config.folder}-${config.generation}`);
  let names;
  try { names = fs.readdirSync(samples).filter(name => name.startsWith(`${hash(payload.session_id)}-`) && name.endsWith(".json")).sort(); } catch { return null; }
  const reading = names.length ? readQuiet(path.join(samples, names.at(-1))) : null;
  return reading && Number.isFinite(reading.cost) && reading.cost >= config.amount ? `Usage Harbor: this session's last known cost is $${reading.cost.toFixed(2)}, at or above your $${config.amount.toFixed(2)} warning amount.` : null;
}
// The post-tool hook delivers a session's notice once per amount. Creating the warned file is the claim, so two
// hooks of one session at the same moment still send it once.
// shortcut: a pending file older than this is dropped, so a session that comes back later gets no notice to Claude,
// only its statusline warning. Raise the bound if that gap matters.
const PENDING_MS = 10 * 60 * 1000;
// Runs only while some pending file exists, so pending files that can no longer deliver are removed here. Otherwise
// every later tool call of any session would start the app. With no usable config, all of the folder's go.
function prune(argument, config, now = Date.now()) {
  const file = configPath(argument);
  if (!file) return;
  const dir = path.dirname(file);
  const folder = path.basename(file, ".json");
  let sets;
  try { sets = readings.sets(dir, folder); } catch { return; }
  for (const samples of sets) {
    const set = path.basename(samples);
    if (!set.startsWith("samples-")) continue;
    const live = config && valid(config.amount) && set === `samples-${folder}-${config.generation}`;
    let names;
    try { names = fs.readdirSync(samples); } catch { continue; }
    for (const name of names.filter(item => item.endsWith(".pending"))) {
      const id = name.slice(0, -".pending".length);
      const pending = path.join(samples, name);
      try {
        const readings = names.filter(item => item.startsWith(`${id}-`) && item.endsWith(".json")).sort();
        const cost = readings.length ? readQuiet(path.join(samples, readings.at(-1)))?.cost : null;
        const stale = !live || names.includes(`${id}.${config.amount}.warned`) || !(cost >= config.amount) ||
          now - fs.statSync(pending).mtimeMs > PENDING_MS;
        if (stale) fs.rmSync(pending, { force: true });
      } catch {}
    }
  }
}
function notify(config, payload) {
  const message = warning(config, payload);
  if (!message) return null;
  const samples = path.join(config.dataDir, `samples-${config.folder}-${config.generation}`);
  const id = hash(payload.session_id);
  fs.rmSync(path.join(samples, `${id}.pending`), { force: true });
  try { fs.writeFileSync(path.join(samples, `${id}.${config.amount}.warned`), "", { flag: "wx", mode: 0o600 }); } catch { return null; }
  return message;
}
if (require.main === module) {
  const deadline = setTimeout(() => process.exit(0), 5000);
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => { if (input.length <= 1048576) input += chunk; });
  process.stdin.on("end", () => {
    clearTimeout(deadline);
    try {
      let payload = null;
      try { payload = input.length <= 1048576 && JSON.parse(input); } catch {}
      if (process.argv[2] === "--record") {
        const config = readConfig(process.argv[3]);
        const reading = bridge.normalizePayload(payload, new Date().toISOString());
        if (config && reading?.folder && folderKey(reading.folder) === config.folder) {
          record(path.dirname(config.dataDir), reading, config.generation);
          const message = warning(config, payload);
          if (message) process.stdout.write(message);
        }
      }
      let message = null;
      const file = process.argv[2];
      if (file !== "--record") {
        let config = readConfig(file);
        // A config that shows Needs repair cannot warn, so all of its pending files are removed.
        try { validateInstalledConfig(config); } catch { config = null; }
        message = notify(config, payload);
        prune(file, config);
      }
      const event = payload?.hook_event_name === "PostToolUseFailure" ? "PostToolUseFailure" : "PostToolUse";
      if (message) process.stdout.write(JSON.stringify({ systemMessage: message, hookSpecificOutput: { hookEventName: event, additionalContext: message } }));
    } catch {}
    process.exitCode = 0;
  });
  process.stdin.on("error", () => { clearTimeout(deadline); process.exitCode = 0; });
}
// Run when the app starts. Rewrite the hooks if a move or update left them pointing at missing paths.
function refresh(options) {
  readings.pruneFolder(paths(options));
  const current = status(options);
  if (!current.moved || !valid(current.amount)) return current;
  return install({ ...options, amount: current.amount });
}
// An AppImage runs from a mount that is new on every launch, so its own file is the path to keep.
const executablePath = (env, fallback) => env.APPIMAGE || fallback;
function uninstallBridge(options) {
  if (status(options).installed || status(options).cleanupPending) uninstall(options, true);
  return bridge.uninstall(options);
}
function deleteReadings(options, approvedFolder) {
  const p = paths(options);
  if (p.id !== approvedFolder) throw new Error("The warning folder changed. Try again.");
  readings.deleteReadings(p);
}
module.exports = { status, install, refresh, executablePath, uninstall, uninstallBridge, record, warning, notify, prune, deleteReadings, folderKey, MARKER };
