"use strict";
// Opt-in bridge into the Claude Code status line: a tiny shell script saves the JSON Claude Code passes on stdin
// for the app and prints one short line. Install and uninstall edit the user's settings.json with great care.
const { isUtf8 } = require("node:buffer");
const { createHash, randomUUID } = require("node:crypto");
const { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, readSync, renameSync, rmSync, statSync, writeFileSync } = require("node:fs");
const { join, resolve, dirname, basename } = require("node:path");
const { MAX_FILE_BYTES, settingsText } = require("./settings-text.cjs");

const MARKER = "usage-harbor-statusline";
// Our command in settings.json ends with the id of the folder it was installed from.
const ENTRY = new RegExp(`${MARKER}.* ([0-9a-f]{12})$`);
const FRESH_MINUTES = 15;
const UTF8_ERROR = "Claude settings must be UTF-8. Nothing was changed.";

const POSIX_SCRIPT = `#!/bin/sh
# ${MARKER}: written by Usage Harbor, removed when you turn the status line off in the app.
exec 2>/dev/null
umask 077
dir=\${0%/*}
# Each Claude folder's command passes its own id, so its reading and its line stay apart from another folder's.
key=\${1:+-$1}
input=$(cat)
if [ -n "$input" ]; then
  tmp="$dir/latest$key.json.$$"
  if printf '%s' "$input" > "$tmp"; then mv -f "$tmp" "$dir/latest$key.json" || rm -f "$tmp"; fi
fi
capture="$dir/../spend-warning/capture-$1.sh"
warning=""
if [ -n "$1" ] && [ -f "$capture" ]; then warning=$(printf '%s' "$input" | sh "$capture" 2>/dev/null); fi
prev="$dir/previous-$1.txt"
if [ -n "$1" ] && [ -s "$prev" ]; then
  if command -v bash >/dev/null; then run=bash; else run=sh; fi
  printf '%s' "$input" | "$run" "$prev"
fi
[ -n "$warning" ] && printf '%s\\n' "$warning"
line="$dir/line$key.txt"
if [ -n "$(find "$line" -mmin -${FRESH_MINUTES})" ]; then
  printf '%s\\n' "$(cat "$line")"
  exit 0
fi
flat=$(printf '%s' "$input" | tr -d ' \\t\\r\\n')
pct() { printf '%s' "$flat" | sed -n "s/.*\\"$1\\":{[^}]*\\"used_percentage\\":\\([0-9.]*\\).*/\\1/p"; }
five=$(pct five_hour)
week=$(pct seven_day)
out=""
[ -n "$five" ] && out="5h $(printf '%.0f' "$five")%"
[ -n "$week" ] && out="\${out:+$out | }week $(printf '%.0f' "$week")%"
[ -n "$out" ] && printf '%s\\n' "$out"
exit 0
`;

// Claude Code on Windows runs the command through Git Bash when installed, else PowerShell; both can start this.
const POWERSHELL_SCRIPT = `# ${MARKER}: written by Usage Harbor, removed when you turn the status line off in the app.
$ErrorActionPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding $false
try { [Console]::InputEncoding = $utf8; [Console]::OutputEncoding = $utf8; $OutputEncoding = $utf8 } catch {}
$dir = $PSScriptRoot
# Each Claude folder's command passes its own id, so its reading and its line stay apart from another folder's.
$key = if ($args[0]) { '-' + $args[0] } else { '' }
$raw = ''
try { $raw = [Console]::In.ReadToEnd() } catch {}
try {
  if ($raw) {
    $tmp = Join-Path $dir ('latest' + $key + '.json.' + $PID)
    $dest = Join-Path $dir ('latest' + $key + '.json')
    [IO.File]::WriteAllText($tmp, $raw, $utf8)
    if (Test-Path -LiteralPath $dest) { [IO.File]::Replace($tmp, $dest, $null) } else { [IO.File]::Move($tmp, $dest) }
  }
} catch {}
$warning = $null
try {
  $capture = Join-Path $dir ('../spend-warning/capture-' + $args[0] + '.ps1')
  if ($args[0] -and (Test-Path -LiteralPath $capture)) { $warning = $raw | & powershell -NoProfile -ExecutionPolicy Bypass -File $capture }
} catch {}
try {
  $prev = Join-Path $dir ('previous-' + $args[0] + '.txt')
  if ($args[0] -and (Test-Path -LiteralPath $prev)) {
    $bash = $env:CLAUDE_CODE_GIT_BASH_PATH
    if (-not $bash) {
      $git = (Get-Command git -CommandType Application | Select-Object -First 1).Source
      if ($git) { $bash = Join-Path (Split-Path (Split-Path $git)) 'bin\\bash.exe' }
    }
    if ($bash -and (Test-Path -LiteralPath $bash)) { $raw | & $bash $prev.Replace('\\', '/') }
    else {
      $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes([IO.File]::ReadAllText($prev)))
      $raw | & powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand $encoded
    }
  }
} catch {}
if ($warning) { Write-Output $warning }
try {
  $line = Join-Path $dir ('line' + $key + '.txt')
  $item = Get-Item -LiteralPath $line
  if ($item -and ((Get-Date) - $item.LastWriteTime).TotalMinutes -lt ${FRESH_MINUTES}) {
    Write-Output ([IO.File]::ReadAllText($line).TrimEnd())
    exit 0
  }
  $limits = ($raw | ConvertFrom-Json).rate_limits
  $parts = @()
  if ($null -ne $limits.five_hour.used_percentage) { $parts += '5h ' + [math]::Round([double]$limits.five_hour.used_percentage) + '%' }
  if ($null -ne $limits.seven_day.used_percentage) { $parts += 'week ' + [math]::Round([double]$limits.seven_day.used_percentage) + '%' }
  if ($parts.Count) { Write-Output ($parts -join ' | ') }
} catch {}
exit 0
`;

const WINDOWS = [["five_hour", "5 hour", 300], ["seven_day", "weekly", 10080]];
const finite = value => typeof value === "number" && Number.isFinite(value);
// The Claude folder a session ran in, from its transcript path: <folder>/projects/<project>/<session>.jsonl.
const folderOf = path => typeof path === "string" ? path.match(/^(.+)[\\/]projects[\\/]/)?.[1] ?? null : null;

// Turns one status line payload into the ledger's `claude` limit value; `at` is when Claude Code sent it.
function normalizePayload(payload, at, now = Date.now()) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const limits = payload.rate_limits && typeof payload.rate_limits === "object" ? payload.rate_limits : {};
  const age = now - Date.parse(at);
  const windows = WINDOWS.flatMap(([key, name, windowMinutes]) => {
    const window = limits[key];
    if (!window || !finite(window.used_percentage)) return [];
    const resetsAt = finite(window.resets_at) ? window.resets_at * 1000 : null;
    if ((resetsAt !== null && resetsAt <= now) || !(age <= windowMinutes * 60000)) return [];
    return [{ name, usedPercent: window.used_percentage, resetsAt: resetsAt === null ? null : new Date(resetsAt).toISOString(), windowMinutes }];
  });
  return {
    at, windows,
    session: typeof payload.session_id === "string" ? payload.session_id : null,
    costUsd: finite(payload.cost?.total_cost_usd) ? payload.cost.total_cost_usd : null,
    hasRateLimits: WINDOWS.some(([key]) => limits[key] && typeof limits[key] === "object"),
    // Every Claude folder's sessions can run the script, so main picks the seat by this. It is not stored.
    folder: folderOf(payload.transcript_path),
  };
}

// The payloads waiting for the app, oldest first: one per Claude folder, named by the id its command passes, so a
// reading from one folder never replaces another's before it is read. A script from before 2.1 writes latest.json.
const PENDING = /^latest(-[0-9a-f]{12})?\.json$/;
function pending(dataDir) {
  const dir = join(dataDir, "statusline");
  let names = [];
  try { names = readdirSync(dir); } catch { /* Nothing saved yet. */ }
  return names.filter(name => PENDING.test(name)).flatMap(name => {
    try { return [{ file: join(dir, name), at: statSync(join(dir, name)).mtime.toISOString() }]; } catch { return []; }
  }).sort((a, b) => a.at.localeCompare(b.at));
}

// When Claude Code last ran the script, in any folder, or null.
const lastSeen = dataDir => pending(dataDir).at(-1)?.at ?? null;

// Every waiting payload as a reading, oldest first. One that cannot be read is left out.
function readLatest(dataDir, now = Date.now()) {
  return pending(dataDir).flatMap(({ file, at }) => {
    try { return [normalizePayload(JSON.parse(readFileSync(file, "utf8")), at, now)].filter(Boolean); } catch { return []; }
  });
}


// The key a folder's installed command passes the script: its id, "" for a command from before 2.1, else undefined.
function emits(claudeDir) {
  const statusLine = readSettings(join(claudeDir, "settings.json")).settings?.statusLine;
  return isOurs(statusLine) ? statusLine.command.match(ENTRY)?.[1] ?? "" : undefined;
}

// Read only the age and window names of expired bridge payloads, without storing their percentages.
function readStale(dataDir, homes, now = Date.now()) {
  return pending(dataDir).flatMap(({ file, at }) => {
    try {
      const payload = JSON.parse(readFileSync(file, "utf8"));
      const folder = folderOf(payload?.transcript_path);
      // The file is named by the key its folder's installed command passes, which an older install keeps after an
      // upgrade. Without a transcript path, only the one folder whose command passes that key can have sent it.
      const key = basename(file).match(PENDING)[1]?.slice(1) ?? "";
      const matches = homes.filter(home => (!folder || home.dir === resolve(folder)) && emits(home.dir) === key);
      if (matches.length !== 1) return [];
      const [home] = matches;
      const windows = WINDOWS.flatMap(([key, name, minutes]) => {
        const window = payload?.rate_limits?.[key];
        if (!finite(window?.used_percentage)) return [];
        const expired = finite(window.resets_at) && window.resets_at * 1000 <= now;
        return expired || now - Date.parse(at) > minutes * 60000 ? [name] : [];
      });
      return windows.length ? [{ folder: home.dir, observedAt: at, windows }] : [];
    } catch { return []; }
  });
}

function writeAtomic(file, text, mode) {
  const beforeRename = arguments[3];
  const tmp = `${file}.${randomUUID()}.tmp`;
  let fd;
  let created = false;
  try {
    fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), mode ?? 0o600);
    created = true;
    writeFileSync(fd, text);
    closeSync(fd);
    fd = undefined;
    if (beforeRename) beforeRename();
    renameSync(tmp, file);
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (created) rmSync(tmp, { force: true });
  }
}

// shortcut: files over 1 MiB are refused, raise the cap if larger settings need support.
function readBackup(file, expected) {
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    const large = "It is larger than 1 MiB, the most Usage Harbor reads. Make it smaller, then try again.";
    if (!stat.isFile()) throw new Error("It is not a regular file. Replace it with a normal file, then try again.");
    if (stat.size > MAX_FILE_BYTES) throw new Error(large);
    if (expected && (stat.dev !== expected.dev || stat.ino !== expected.ino)) throw new Error("It changed while Usage Harbor read it. Try again.");
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    const length = readSync(fd, buffer, 0, buffer.length, 0);
    if (length > MAX_FILE_BYTES) throw new Error(large);
    return buffer.subarray(0, length);
  } finally { closeSync(fd); }
}

// The line the script prints while it is fresh. With claudeDir it is that folder's own line, named by the id its
// installed command passes, and a folder without the script has none. Without claudeDir it is line.txt, which a
// script from before 2.1 prints in whichever folder runs it.
function writeLine(dataDir, text, claudeDir) {
  const id = claudeDir === undefined ? "" : readSettings(join(claudeDir, "settings.json")).settings?.statusLine?.command?.match?.(ENTRY)?.[1];
  if (id === undefined) return;
  const dir = join(dataDir, "statusline");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `line${id && "-" + id}.txt`);
  const line = String(text ?? "").replace(/[\r\n]+/g, " ").trim();
  if (line) writeAtomic(file, line);
  else rmSync(file, { force: true });
}

function realPath(file) {
  const parts = [];
  let cur = resolve(file);
  while (true) {
    try { return join(realpathSync(cur), ...parts); } catch {
      const parent = dirname(cur);
      if (parent === cur) return resolve(file);
      parts.unshift(basename(cur));
      cur = parent;
    }
  }
}

function paths({ claudeDir, dataDir }) {
  const settingsFile = join(claudeDir, "settings.json");
  const dir = resolve(dataDir, "statusline");
  // One id per real settings file (resolving existing ancestors), so two folders symlinked to one file share one state.
  const id = createHash("sha256").update(realPath(settingsFile)).digest("hex").slice(0, 12);
  return { settingsFile, dir, id, state: join(dir, `state-${id}.json`), previous: join(dir, `previous-${id}.txt`) };
}

function settingsIdentity(file) {
  let entry;
  try { entry = lstatSync(file); } catch (error) {
    if (error.code === "ENOENT") { return null; }
    throw error;
  }
  let target;
  try { target = realpathSync(file); } catch (error) {
    if (error.code === "ENOENT") throw new Error("It is a link to a file that no longer exists. Fix or remove the link, then try again.");
    throw error;
  }
  const object = statSync(target);
  return { target, entryDev: entry.dev, entryIno: entry.ino, dev: object.dev, ino: object.ino };
}

function checkIdentity(file, expected) {
  const actual = settingsIdentity(file);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("Settings changed while saving. Try again.");
}

const parseSettings = text => JSON.parse(text.replace(/^\uFEFF/, ""));

// Strict read: a missing file is an empty object, anything that is not a JSON object is refused.
function readSettings(settingsFile) {
  let text;
  let identity;
  try {
    identity = settingsIdentity(settingsFile);
    if (!identity) return { settings: {}, text: null, identity: null };
    const bytes = readBackup(identity.target, identity);
    if (!isUtf8(bytes)) return { error: UTF8_ERROR };
    text = bytes.toString("utf8");
    checkIdentity(settingsFile, identity);
  } catch (error) {
    return { error: `Could not read ${settingsFile}: ${error.message}` };
  }
  let settings;
  try {
    settings = parseSettings(text);
  } catch (error) {
    return { error: `${settingsFile} is not valid JSON (${error.message}). Fix it first; nothing was changed.` };
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return { error: `${settingsFile} does not hold a JSON object. Fix it first; nothing was changed.` };
  }
  return { settings, text, identity };
}

const digest = text => createHash("sha256").update(text).digest("hex");

function checkSettings(file, text, identity) {
  checkIdentity(file, identity);
  const same = identity ? readBackup(identity.target, identity).equals(Buffer.from(text)) : text === null;
  if (!same) throw new Error("Settings changed while saving. Try again.");
  checkIdentity(file, identity);
}

// Follow a symlinked settings.json (dotfile managers) so the link itself survives.
function saveSettings(settingsFile, settings, text, data, identity) {
  if (data === undefined) data = settingsText(settings, text);
  checkSettings(settingsFile, text, identity);
  const target = identity?.target ?? settingsFile;
  const mode = identity ? statSync(target).mode & 0o777 : undefined;
  writeAtomic(target, data, mode, () => checkSettings(settingsFile, text, identity));
}

function removeSettings(settingsFile, text, identity) {
  if (!lstatSync(settingsFile).isFile()) throw new Error("Settings changed while saving. Try again.");
  checkSettings(settingsFile, text, identity);
  rmSync(identity.target);
}

const isOurs = statusLine => typeof statusLine?.command === "string" && statusLine.command.includes(MARKER);

function command(dir, id, platform) {
  if (platform === "win32") {
    const script = join(dir, `${MARKER}.ps1`).replace(/\\/g, "/");
    if (/["`$]/.test(script)) throw new Error(`The data folder path ${script} has characters the status line command cannot quote.`);
    return `powershell -NoProfile -ExecutionPolicy Bypass -File "${script}" ${id}`;
  }
  return `sh '${join(dir, `${MARKER}.sh`).replace(/'/g, "'\\''")}' ${id}`;
}

function readState(file) {
  try {
    return JSON.parse(readBackup(file).toString("utf8"));
  } catch {
    return null;
  }
}

function readBackupState(file) {
  try { return parseSettings(readBackup(file).toString("utf8")); }
  catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

function status(options) {
  const { settingsFile, state } = paths(options);
  const { settings, error } = readSettings(settingsFile);
  if (error) return { installed: false, previous: null, settingsFile, error };
  const installed = isOurs(settings.statusLine);
  const previous = installed ? readState(state)?.previous ?? null : settings.statusLine ?? null;
  return { installed, previous, settingsFile, error: null };
}

function installText({ dir, id }, settings, text, platform) {
  const previous = settings.statusLine;
  const installed = isOurs(previous);
  const ours = command(dir, id, platform);
  if (installed && previous.command === ours) return;
  return settingsText(settings, text, () => {
    const kept = previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {};
    settings.statusLine = installed ? { ...kept, command: ours } : { ...kept, type: "command", command: ours };
  });
}

function previewRefresh(options, { settings, text }) {
  if (!isOurs(settings.statusLine)) return null;
  const { platform = process.platform } = options;
  return installText(paths(options), settings, text, platform) ?? text;
}

status.helpers = { realPath, readSettings, settingsText, saveSettings, removeSettings, writeAtomic, readBackup, previewRefresh, previewUninstall };

function install({ claudeDir, dataDir, platform = process.platform }) {
  const p = paths({ claudeDir, dataDir });
  const { settings, text, identity, error } = readSettings(p.settingsFile);
  if (error) return { installed: false, previous: null, settingsFile: p.settingsFile, error };
  const had = Object.hasOwn(settings, "statusLine");
  const previous = settings.statusLine;
  const installed = isOurs(previous);
  let data;
  try {
    data = installText(p, settings, text, platform);
  } catch (failure) {
    return { installed: false, previous: null, settingsFile: p.settingsFile, error: failure.message };
  }
  mkdirSync(p.dir, { recursive: true });
  writeAtomic(join(p.dir, `${MARKER}.sh`), POSIX_SCRIPT, 0o755);
  writeAtomic(join(p.dir, `${MARKER}.ps1`), POWERSHELL_SCRIPT);
  if (installed) {
    // An entry from an older install or another data folder: point it here, and rebuild the saved previous
    // statusline from the backup when this folder has none, so undo and chaining still work.
    if (data !== undefined) {
      if (!existsSync(p.state)) {
        const backup = readBackupState(p.settingsFile + ".usage-harbor-backup");
        const had = backup !== null && Object.hasOwn(backup, "statusLine") && !isOurs(backup.statusLine);
        const previous = had ? backup.statusLine : null;
        writeAtomic(p.state, JSON.stringify({ settingsFile: p.settingsFile, had, previous }));
        if (typeof previous?.command === "string" && previous.command.trim()) writeAtomic(p.previous, previous.command);
        else rmSync(p.previous, { force: true });
      }
      saveSettings(p.settingsFile, settings, text, data, identity);
    }
    return status({ claudeDir, dataDir });
  }

  const backup = p.settingsFile + ".usage-harbor-backup";
  // What these files held before, so a refused settings write below leaves no backup or state of this attempt behind.
  const before = [p.state, p.previous, backup].map(file => { try { return [file, readBackup(file)]; } catch { return [file, null]; } });
  // wrote lets undo put the original bytes back while the file is as this install left it. created: there was none.
  // The backup's real path, so undo never follows a folder symlink that points somewhere else by then.
  writeAtomic(p.state, JSON.stringify({ settingsFile: p.settingsFile, backupFile: realPath(backup), had, previous: had ? previous : null,
    wrote: digest(data), created: text === null }));
  if (typeof previous?.command === "string" && previous.command.trim()) writeAtomic(p.previous, previous.command);
  else rmSync(p.previous, { force: true });

  // A fresh backup on every fresh install, so undo never falls back to a statusline from an older install.
  if (text !== null) writeAtomic(backup, Buffer.from(text), 0o600);
  else mkdirSync(claudeDir, { recursive: true });
  try { saveSettings(p.settingsFile, settings, text, data, identity); }
  catch (error) {
    // The settings file was not replaced, so whatever it holds now, an editor's change included, stays as it is.
    const failed = [];
    for (const [file, was] of before) {
      try { if (was === null) rmSync(file, { force: true }); else writeAtomic(file, was, 0o600); } catch (cause) { failed.push(cause.message); }
    }
    throw failed.length ? new Error(`${error.message} Cleanup failed: ${failed.join(", ")}`) : error;
  }
  return status({ claudeDir, dataDir });
}

function planUninstall(p, settings, text) {
  // Only our own value is replaced; a status line the user set since then stays as it is.
  // A bridge installed before ids followed symlinks passes its old id, and its state sits under that id. That state
  // is used only when it was saved for this same settings file.
  const old = settings.statusLine?.command?.match?.(ENTRY)?.[1];
  const legacy = old && old !== p.id ? { state: join(p.dir, `state-${old}.json`), previous: join(p.dir, `previous-${old}.txt`) } : null;
  const legacyState = legacy && readState(legacy.state);
  const ownLegacy = typeof legacyState?.settingsFile === "string" && realPath(legacyState.settingsFile) === realPath(p.settingsFile);
  let state = ownLegacy ? legacyState : readState(p.state);
  // Only the backup this install's state recorded is restored or deleted, and only while its real path is still the
  // one saved at install (an older state saved only its settings file). Without such a state, no backup is touched,
  // as the backup behind this path may belong to another folder a symlink now points at.
  const recorded = state?.backupFile || (typeof state?.settingsFile === "string" ? realPath(state.settingsFile + ".usage-harbor-backup") : null);
  const backupFile = recorded && realPath(recorded) === recorded ? recorded : null;
  let data;
  if (text !== null && isOurs(settings.statusLine)) {
    const untouched = state?.wrote === digest(text);
    if (!state) {
      const backup = readBackupState(p.settingsFile + ".usage-harbor-backup");
      state = backup && Object.hasOwn(backup, "statusLine") && !isOurs(backup.statusLine) ? { had: true, previous: backup.statusLine } : { had: false };
    }
    // Nothing else changed since the install: the file it made goes, and an older file comes back byte for byte.
    if (untouched && state.created) data = null;
    else if (untouched && backupFile && existsSync(backupFile) && !state.created) data = readBackup(backupFile);
    else data = settingsText(settings, text, () => {
      if (state.had) settings.statusLine = state.previous;
      else delete settings.statusLine;
    });
  }
  return { backupFile, data, legacy, ownLegacy };
}

function previewUninstall(options, expected) {
  if (expected === null) return;
  if (Buffer.isBuffer(expected) && !isUtf8(expected)) throw new Error(UTF8_ERROR);
  const text = expected.toString();
  const settings = parseSettings(text);
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("Claude settings must contain a JSON object. Nothing was changed.");
  planUninstall(paths(options), settings, text);
}

function uninstall({ claudeDir, dataDir }) {
  const p = paths({ claudeDir, dataDir });
  const { settings, text, identity, error } = readSettings(p.settingsFile);
  if (error) return { installed: false, previous: null, settingsFile: p.settingsFile, error };
  const { backupFile, data, legacy, ownLegacy } = planUninstall(p, settings, text);
  if (data === null) removeSettings(p.settingsFile, text, identity);
  else if (data !== undefined) saveSettings(p.settingsFile, settings, text, data, identity);
  rmSync(p.state, { force: true });
  rmSync(p.previous, { force: true });
  if (ownLegacy) { rmSync(legacy.state, { force: true }); rmSync(legacy.previous, { force: true }); }
  // The backup is a full copy of the settings, env block included, so it does not stay behind.
  if (backupFile) rmSync(backupFile, { force: true });
  return status({ claudeDir, dataDir });
}

module.exports = { status, install, uninstall, readLatest, readStale, lastSeen, writeLine, normalizePayload, MARKER };
