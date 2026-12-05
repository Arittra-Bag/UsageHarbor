"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const bridge = require("./statusline.cjs");
for (const [name, helper] of Object.entries(bridge.status.helpers)) bridge[name] ??= helper;
const MARKER = "usage-harbor-spend-warning";
const hash = value => createHash("sha256").update(value).digest("hex");
const valid = value => typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1000000;
const folderKey = folder => hash(bridge.realPath(path.join(folder, "settings.json")));
const atomic = bridge.writeAtomic;
const read = file => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const marked = command => typeof command === "string" && new RegExp(` # ${MARKER}(?: [a-f0-9]{32})?$`).test(command);
const ours = item => item?.hooks?.some(h => h?.type === "command" && marked(h.command));
const withoutOurs = entries => entries.flatMap(item => {
  if (!ours(item)) return [item];
  const kept = item.hooks.filter(h => !(h?.type === "command" && marked(h.command)));
  return kept.length ? [{ ...item, hooks: kept }] : [];
});
function paths({ claudeDir, dataDir }) {
  const settings = path.join(claudeDir, "settings.json");
  const dir = path.join(dataDir, "spend-warning");
  const id = folderKey(claudeDir);
  return { settings, dir, id, capture: path.join(dir, `capture-${id.slice(0, 12)}`), config: path.join(dir, `${id}.json`), backup: `${settings}.${MARKER}-backup` };
}
function status(options) {
  const p = paths(options);
  const result = bridge.readSettings(p.settings);
  if (result.error) return { installed: false, amount: null, error: result.error };
  const hooks = result.settings.hooks;
  const installed = [hooks?.PreToolUse, hooks?.PostToolUse, hooks?.PostToolUseFailure].some(entries => Array.isArray(entries) && entries.some(ours));
  const cleanupPending = !installed && [p.config, `${p.capture}.sh`, `${p.capture}.ps1`, p.backup].some(file => fs.existsSync(file));
  return { installed, cleanupPending, amount: read(p.config)?.amount ?? null, error: null };
}
function install(options) {
  const { amount, executable, script, platform = process.platform } = options;
  if (!valid(amount)) throw new Error("Enter an amount greater than zero and no more than $1,000,000.");
  if (bridge.status(options).installed) {
    const refreshed = bridge.install(options);
    if (refreshed.error) throw new Error(refreshed.error);
  }
  const p = paths(options);
  const { settings, text, identity, error } = bridge.readSettings(p.settings);
  if (error) throw new Error(error);
  const files = [p.config, `${p.capture}.sh`, `${p.capture}.ps1`, p.backup, path.join(p.dir, `${MARKER}.ps1`)];
  const saved = files.map(file => {
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile()) throw new Error(`Cannot replace ${file}.`);
      return { file, data: bridge.readBackup(file), mode: stat.mode & 0o777 };
    } catch (failure) {
      if (failure.code === "ENOENT") return { file, data: null };
      throw failure;
    }
  });
  if (settings.hooks !== undefined && (!settings.hooks || typeof settings.hooks !== "object" || Array.isArray(settings.hooks))) throw new Error("Hooks must be an object. Nothing was changed.");
  const hooks = settings.hooks ?? {};
  for (const event of ["PreToolUse", "PostToolUse", "PostToolUseFailure"]) {
    if (hooks[event] !== undefined && !Array.isArray(hooks[event])) throw new Error(`${event} hooks must be an array. Nothing was changed.`);
  }
  const quote = value => `'${value.replace(/'/g, "'\\''")}'`;
  let command;
  const current = hooks.PostToolUse ?? [];
  const failures = hooks.PostToolUseFailure ?? [];
  const existing = current.some(ours) || failures.some(ours);
  const legacy = hooks.PreToolUse ?? [];
  const previous = read(p.config);
  const resuming = existing && previous && /^[a-f0-9]{32}$/.test(previous.generation ?? "");
  const state = resuming ? previous : { created: text === null, generation: randomUUID().replace(/-/g, "") };
  if (!/^[a-f0-9]{32}$/.test(state.generation ?? "")) throw new Error("The warning data is invalid. Turn it off and on again.");
  try {
    if (!resuming && text !== null) bridge.writeAtomic(p.backup, Buffer.from(text), 0o600);
    if (platform === "win32") {
      const launcher = path.join(p.dir, `${MARKER}.ps1`).replace(/\\/g, "/");
      if (/["`$]/.test(launcher)) throw new Error("The data folder path cannot be quoted for the hook.");
      const ps = value => `'${value.replace(/'/g, "''")}'`;
      fs.mkdirSync(p.dir, { recursive: true });
      atomic(launcher, `$env:ELECTRON_RUN_AS_NODE = '1'\ntry { & ${ps(executable)} ${ps(script)} ${ps(p.config)} } catch {}\nexit 0\n`);
      command = `powershell -NoProfile -ExecutionPolicy Bypass -File "${launcher}"; exit 0`;
    } else {
      command = `ELECTRON_RUN_AS_NODE=1 ${quote(executable)} ${quote(script)} ${quote(p.config)} || true`;
    }
    const ps = value => `'${value.replace(/'/g, "''")}'`;
    fs.mkdirSync(p.dir, { recursive: true });
    atomic(`${p.capture}.sh`, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 ${quote(executable)} ${quote(script)} --record ${quote(p.config)} 2>/dev/null\nexit 0\n`, 0o700);
    atomic(`${p.capture}.ps1`, `$env:ELECTRON_RUN_AS_NODE = '1'\ntry { & ${ps(executable)} ${ps(script)} --record ${ps(p.config)} } catch {}\nexit 0\n`, 0o600);
    // The generation in the installed command proves that capture belongs to a committed setup.
    command += ` # ${MARKER} ${state.generation}`;
    const next = withoutOurs(current);
    next.push({ hooks: [{ type: "command", command, async: true, onFailure: "continue" }] });
    const failed = withoutOurs(failures);
    failed.push({ hooks: [{ type: "command", command, async: true, onFailure: "continue" }] });
    settings.hooks = { ...hooks, PostToolUse: next, PostToolUseFailure: failed };
    if (legacy.some(ours)) {
      const kept = withoutOurs(legacy);
      if (kept.length) settings.hooks.PreToolUse = kept;
      else delete settings.hooks.PreToolUse;
    }
    fs.mkdirSync(p.dir, { recursive: true });
    fs.mkdirSync(path.join(p.dir, `samples-${p.id}-${state.generation}`), { recursive: true, mode: 0o700 });
    const data = bridge.settingsText(settings, text);
    if (!resuming) state.wrote = hash(data);
    atomic(p.config, JSON.stringify({ ...state, amount, folder: p.id, dataDir: p.dir, settingsFile: p.settings }), 0o600);
    if (text === null) fs.mkdirSync(options.claudeDir, { recursive: true });
    bridge.saveSettings(p.settings, settings, text, data, identity);
  } catch (failure) {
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
    if (errors.length) throw new Error(`${failure.message} Cleanup failed: ${errors.join(", ")}`);
    throw failure;
  }
  return { installed: true, cleanupPending: false, amount, error: null };
}
function uninstall(options) {
  const p = paths(options);
  const { settings, text, identity, error } = bridge.readSettings(p.settings);
  if (error) throw new Error(error);
  const config = read(p.config);
  let retired = null;
  let samples = null;
  if (/^[a-f0-9]{32}$/.test(config?.generation ?? "")) {
    samples = path.join(p.dir, `samples-${p.id}-${config.generation}`);
    retired = path.join(p.dir, `retired-${p.id}-${config.generation}`);
    try { fs.renameSync(samples, retired); }
    catch (error) { if (error.code === "ENOENT") retired = null; else throw error; }
  }
  try {
    const hooks = settings.hooks;
    if (hooks && typeof hooks === "object" && !Array.isArray(hooks)) {
      let changed = false;
      for (const event of ["PreToolUse", "PostToolUse", "PostToolUseFailure"]) {
        const current = hooks[event];
        if (!Array.isArray(current) || !current.some(ours)) continue;
        const next = withoutOurs(current);
        if (next.length) hooks[event] = next;
        else delete hooks[event];
        changed = true;
      }
      if (changed) {
        if (!Object.keys(hooks).length) delete settings.hooks;
        const state = read(p.config);
        if (state?.wrote === hash(text) && state.created) bridge.removeSettings(p.settings, text, identity);
        else if (state?.wrote === hash(text) && fs.existsSync(p.backup)) {
          const backup = bridge.readBackup(p.backup);
          let old;
          try { old = JSON.parse(backup.toString("utf8").replace(/^﻿/, "")); } catch {}
          const unsafe = [old?.hooks?.PreToolUse, old?.hooks?.PostToolUse, old?.hooks?.PostToolUseFailure]
            .some(entries => Array.isArray(entries) && entries.some(ours));
          bridge.saveSettings(p.settings, settings, text, old && !unsafe ? backup : undefined, identity);
        } else bridge.saveSettings(p.settings, settings, text, undefined, identity);
      }
    }
  } catch (failure) {
    if (retired) {
      try { fs.renameSync(retired, samples); }
      catch (error) { throw new Error(`${failure.message} Could not restore the warning data: ${error.message}`); }
    }
    throw failure;
  }
  fs.rmSync(p.config, { force: true });
  fs.rmSync(`${p.capture}.sh`, { force: true });
  fs.rmSync(`${p.capture}.ps1`, { force: true });
  fs.rmSync(p.backup, { force: true });
  return status(options);
}
function record(dataDir, reading) {
  const time = Date.parse(reading.at);
  if (!reading.folder || typeof reading.session !== "string" || !reading.session || reading.session.length > 512 || !Number.isFinite(reading.costUsd) || reading.costUsd < 0 || !Number.isFinite(time) || time < 0) return;
  const dir = path.join(dataDir, "spend-warning");
  const folder = folderKey(reading.folder);
  const config = read(path.join(dir, `${folder}.json`));
  if (!/^[a-f0-9]{32}$/.test(config?.generation ?? "") || typeof config.settingsFile !== "string") return;
  const settings = bridge.readSettings(config.settingsFile).settings;
  const marker = ` # ${MARKER} ${config.generation}`;
  const committed = [settings?.hooks?.PostToolUse, settings?.hooks?.PostToolUseFailure].some(entries => Array.isArray(entries) && entries.some(item => item?.hooks?.some(h => h?.type === "command" && typeof h.command === "string" && h.command.endsWith(marker))));
  if (!committed) return;
  const samples = path.join(dir, `samples-${folder}-${config.generation}`);
  const prefix = `${hash(reading.session)}-`;
  const name = `${prefix}${String(time).padStart(16, "0")}-${randomUUID()}.json`;
  const previous = fs.readdirSync(samples).filter(item => item.startsWith(prefix) && item.endsWith(".json") && item < name);
  atomic(path.join(samples, name), JSON.stringify({ at: reading.at, cost: reading.costUsd }), 0o600);
  for (const item of previous) fs.rmSync(path.join(samples, item), { force: true });
}
function warning(config, payload) {
  if (!config || !valid(config.amount) || typeof config.folder !== "string" || !/^[a-f0-9]{64}$/.test(config.folder) || typeof config.dataDir !== "string" || !/^[a-f0-9]{32}$/.test(config.generation ?? "") || typeof payload?.session_id !== "string" || !payload.session_id || payload.session_id.length > 512) return null;
  const samples = path.join(config.dataDir, `samples-${config.folder}-${config.generation}`);
  let names;
  try { names = fs.readdirSync(samples).filter(name => name.startsWith(`${hash(payload.session_id)}-`) && name.endsWith(".json")).sort(); } catch { return null; }
  const reading = names.length ? read(path.join(samples, names.at(-1))) : null;
  return reading && Number.isFinite(reading.cost) && reading.cost >= config.amount ? `Usage Harbor: this session's last known cost is $${reading.cost.toFixed(2)}, at or above your $${config.amount.toFixed(2)} warning amount.` : null;
}
if (require.main === module) {
  const deadline = setTimeout(() => process.exit(0), 5000);
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => { if (input.length <= 1048576) input += chunk; });
  process.stdin.on("end", () => {
    clearTimeout(deadline);
    try {
      const payload = input.length <= 1048576 && JSON.parse(input);
      if (process.argv[2] === "--record") {
        const config = read(process.argv[3]);
        const reading = bridge.normalizePayload(payload, new Date().toISOString());
        if (config && reading?.folder && folderKey(reading.folder) === config.folder) {
          record(path.dirname(config.dataDir), reading);
          const message = warning(config, payload);
          if (message) process.stdout.write(message);
        }
      }
      const message = process.argv[2] !== "--record" && warning(read(process.argv[2]), payload);
      const event = payload?.hook_event_name === "PostToolUseFailure" ? "PostToolUseFailure" : "PostToolUse";
      if (message) process.stdout.write(JSON.stringify({ systemMessage: message, hookSpecificOutput: { hookEventName: event, additionalContext: message } }));
    } catch {}
    process.exitCode = 0;
  });
  process.stdin.on("error", () => { clearTimeout(deadline); process.exitCode = 0; });
}
function uninstallBridge(options) {
  if (status(options).installed || status(options).cleanupPending) uninstall(options);
  return bridge.uninstall(options);
}
module.exports = { status, install, uninstall, uninstallBridge, record, warning, folderKey, MARKER };
