"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const bridge = require("./statusline.cjs");
const MARKER = "usage-harbor-spend-warning";
const hash = value => createHash("sha256").update(value).digest("hex");
const valid = value => typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1000000;
const folderKey = folder => hash(bridge.realPath(path.join(folder, "settings.json")));
const atomic = (file, data, mode) => {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try { fs.writeFileSync(tmp, data, { mode }); fs.renameSync(tmp, file); }
  finally { try { fs.rmSync(tmp, { force: true }); } catch {} }
};
const read = file => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const ours = item => item?.hooks?.some(h => h?.type === "command" && typeof h.command === "string" && h.command.endsWith(` # ${MARKER}`));
function paths({ claudeDir, dataDir }) {
  const settings = path.join(claudeDir, "settings.json");
  const dir = path.join(dataDir, "spend-warning");
  const id = folderKey(claudeDir);
  return { settings, dir, id, config: path.join(dir, `${id}.json`), backup: `${settings}.${MARKER}-backup` };
}
function status(options) {
  const p = paths(options);
  const result = bridge.readSettings(p.settings);
  if (result.error) return { installed: false, amount: null, error: result.error };
  const entries = result.settings.hooks?.PreToolUse;
  return { installed: Array.isArray(entries) && entries.some(ours), amount: read(p.config)?.amount ?? null, error: null };
}
function install(options) {
  const { amount, executable, script, platform = process.platform } = options;
  if (!valid(amount)) throw new Error("Enter an amount greater than zero and no more than $1,000,000.");
  const p = paths(options);
  const { settings, text, error } = bridge.readSettings(p.settings);
  if (error) throw new Error(error);
  if (settings.hooks !== undefined && (!settings.hooks || typeof settings.hooks !== "object" || Array.isArray(settings.hooks))) throw new Error("Hooks must be an object. Nothing was changed.");
  const hooks = settings.hooks ?? {};
  if (hooks.PreToolUse !== undefined && !Array.isArray(hooks.PreToolUse)) throw new Error("PreToolUse hooks must be an array. Nothing was changed.");
  const quote = value => `'${value.replace(/'/g, "'\\''")}'`;
  let command;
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
  // The marker is part of the command so undo removes only this entry.
  command += ` # ${MARKER}`;
  const current = hooks.PreToolUse ?? [];
  const next = current.flatMap(item => {
    if (!ours(item)) return [item];
    const kept = item.hooks.filter(h => !(h?.type === "command" && typeof h.command === "string" && h.command.endsWith(` # ${MARKER}`)));
    return kept.length ? [{ ...item, hooks: kept }] : [];
  });
  next.push({ hooks: [{ type: "command", command, timeout: 10 }] });
  settings.hooks = { ...hooks, PreToolUse: next };
  fs.mkdirSync(p.dir, { recursive: true });
  const previous = read(p.config);
  const state = current.some(ours) && previous ? previous : { created: text === null };
  atomic(p.config, JSON.stringify({ ...state, amount, folder: p.id, dataDir: p.dir }), 0o600);
  if (!current.some(ours) && text !== null) fs.copyFileSync(p.settings, p.backup);
  if (text === null) fs.mkdirSync(options.claudeDir, { recursive: true });
  bridge.saveSettings(p.settings, settings, text);
  if (!current.some(ours)) {
    state.wrote = hash(fs.readFileSync(p.settings));
    atomic(p.config, JSON.stringify({ ...state, amount, folder: p.id, dataDir: p.dir }), 0o600);
  }
  return status(options);
}
function uninstall(options) {
  const p = paths(options);
  const { settings, text, error } = bridge.readSettings(p.settings);
  if (error) throw new Error(error);
  const hooks = settings.hooks;
  if (hooks && typeof hooks === "object" && !Array.isArray(hooks) && Array.isArray(hooks.PreToolUse)) {
    const current = hooks.PreToolUse;
    const next = current.flatMap(item => {
      if (!ours(item)) return [item];
      const kept = item.hooks.filter(h => !(h?.type === "command" && typeof h.command === "string" && h.command.endsWith(` # ${MARKER}`)));
      return kept.length ? [{ ...item, hooks: kept }] : [];
    });
    if (next.length !== current.length || current.some(ours)) {
      if (next.length) hooks.PreToolUse = next;
      else delete hooks.PreToolUse;
      if (!Object.keys(hooks).length) delete settings.hooks;
      const state = read(p.config);
      if (state?.wrote === hash(text) && state.created) fs.rmSync(p.settings);
      else if (state?.wrote === hash(text) && fs.existsSync(p.backup)) bridge.saveSettings(p.settings, settings, text, fs.readFileSync(p.backup));
      else bridge.saveSettings(p.settings, settings, text);
    }
  }
  fs.rmSync(p.config, { force: true });
  fs.rmSync(p.backup, { force: true });
  return status(options);
}
function record(dataDir, reading) {
  if (!reading.folder || typeof reading.session !== "string" || !reading.session || reading.session.length > 512 || !Number.isFinite(reading.costUsd) || reading.costUsd < 0 || !Number.isFinite(Date.parse(reading.at))) return;
  const dir = path.join(dataDir, "spend-warning");
  const folder = folderKey(reading.folder);
  if (!fs.existsSync(path.join(dir, `${folder}.json`))) return;
  const file = path.join(dir, `${folder}-${hash(reading.session)}.json`);
  const old = read(file);
  if (old && Date.parse(old.at) > Date.parse(reading.at)) return;
  atomic(file, JSON.stringify({ at: reading.at, cost: reading.costUsd }), 0o600);
}
function warning(config, payload) {
  if (!config || !valid(config.amount) || typeof config.folder !== "string" || !/^[a-f0-9]{64}$/.test(config.folder) || typeof config.dataDir !== "string" || typeof payload?.session_id !== "string" || !payload.session_id || payload.session_id.length > 512) return null;
  const reading = read(path.join(config.dataDir, `${config.folder}-${hash(payload.session_id)}.json`));
  return reading && Number.isFinite(reading.cost) && reading.cost >= config.amount ? `Usage Harbor: this session's last known cost is $${reading.cost.toFixed(2)}, at or above your $${config.amount.toFixed(2)} warning amount.` : null;
}
if (require.main === module) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => { if (input.length <= 1048576) input += chunk; });
  process.stdin.on("end", () => {
    try {
      const message = input.length <= 1048576 && warning(read(process.argv[2]), JSON.parse(input));
      if (message) process.stdout.write(JSON.stringify({ systemMessage: message, hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: message } }));
    } catch {}
    process.exitCode = 0;
  });
  process.stdin.on("error", () => { process.exitCode = 0; });
}
module.exports = { status, install, uninstall, record, warning, folderKey, MARKER };
