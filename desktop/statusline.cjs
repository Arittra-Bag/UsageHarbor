"use strict";
// Opt-in bridge into the Claude Code status line: a tiny shell script saves the JSON Claude Code passes on stdin
// for the app and prints one short line. Install and uninstall edit the user's settings.json with great care.
const { createHash } = require("node:crypto");
const { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");

const MARKER = "usage-harbor-statusline";
const FRESH_MINUTES = 15;

const POSIX_SCRIPT = `#!/bin/sh
# ${MARKER}: written by Usage Harbor, removed when you turn the status line off in the app.
exec 2>/dev/null
umask 077
dir=\${0%/*}
input=$(cat)
if [ -n "$input" ]; then
  tmp="$dir/latest.json.$$"
  if printf '%s' "$input" > "$tmp"; then mv -f "$tmp" "$dir/latest.json" || rm -f "$tmp"; fi
fi
prev="$dir/previous-$1.txt"
if [ -n "$1" ] && [ -s "$prev" ]; then
  if command -v bash >/dev/null; then run=bash; else run=sh; fi
  printf '%s' "$input" | "$run" "$prev"
fi
line="$dir/line.txt"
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
$raw = ''
try { $raw = [Console]::In.ReadToEnd() } catch {}
try {
  if ($raw) {
    $tmp = Join-Path $dir ('latest.json.' + $PID)
    $dest = Join-Path $dir 'latest.json'
    [IO.File]::WriteAllText($tmp, $raw, $utf8)
    if (Test-Path -LiteralPath $dest) { [IO.File]::Replace($tmp, $dest, $null) } else { [IO.File]::Move($tmp, $dest) }
  }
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
try {
  $line = Join-Path $dir 'line.txt'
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

function readLatest(dataDir, now = Date.now()) {
  const file = join(dataDir, "statusline", "latest.json");
  try {
    const at = statSync(file).mtime.toISOString();
    return normalizePayload(JSON.parse(readFileSync(file, "utf8")), at, now);
  } catch {
    return null;
  }
}

function writeAtomic(file, text, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, mode === undefined ? undefined : { mode });
  try {
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

function writeLine(dataDir, text) {
  const dir = join(dataDir, "statusline");
  mkdirSync(dir, { recursive: true });
  const line = String(text ?? "").replace(/[\r\n]+/g, " ").trim();
  if (line) writeAtomic(join(dir, "line.txt"), line);
  else rmSync(join(dir, "line.txt"), { force: true });
}

function paths({ claudeDir, dataDir }) {
  const settingsFile = join(claudeDir, "settings.json");
  const dir = resolve(dataDir, "statusline");
  // One id per settings file, so two Claude config folders keep separate previous status lines.
  const id = createHash("sha256").update(resolve(settingsFile)).digest("hex").slice(0, 12);
  return { settingsFile, dir, id, state: join(dir, `state-${id}.json`), previous: join(dir, `previous-${id}.txt`) };
}

// Strict read: a missing file is an empty object, anything that is not a JSON object is refused.
function readSettings(settingsFile) {
  let text;
  try {
    text = readFileSync(settingsFile, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { settings: {}, text: null };
    return { error: `Could not read ${settingsFile}: ${error.message}` };
  }
  let settings;
  try {
    settings = JSON.parse(text.replace(/^﻿/, ""));
  } catch (error) {
    return { error: `${settingsFile} is not valid JSON (${error.message}). Fix it first; nothing was changed.` };
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return { error: `${settingsFile} does not hold a JSON object. Fix it first; nothing was changed.` };
  }
  return { settings, text };
}

function saveSettings(settingsFile, settings, text) {
  const indent = text?.match(/\n([ \t]+)"/)?.[1] ?? 2;
  const ending = text === null || /\n$/.test(text) ? "\n" : "";
  // Follow a symlinked settings.json (dotfile managers) so the link itself survives.
  const target = text === null ? settingsFile : realpathSync(settingsFile);
  const mode = text === null ? undefined : statSync(target).mode & 0o777;
  writeAtomic(target, JSON.stringify(settings, null, indent) + ending, mode);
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
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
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

function install({ claudeDir, dataDir, platform = process.platform }) {
  const p = paths({ claudeDir, dataDir });
  const { settings, text, error } = readSettings(p.settingsFile);
  if (error) return { installed: false, previous: null, settingsFile: p.settingsFile, error };
  let ours;
  try {
    ours = command(p.dir, p.id, platform);
  } catch (failure) {
    return { installed: false, previous: null, settingsFile: p.settingsFile, error: failure.message };
  }
  mkdirSync(p.dir, { recursive: true });
  writeAtomic(join(p.dir, `${MARKER}.sh`), POSIX_SCRIPT, 0o755);
  writeAtomic(join(p.dir, `${MARKER}.ps1`), POWERSHELL_SCRIPT);
  if (isOurs(settings.statusLine)) {
    // An entry from an older install or another data folder: point it here, and rebuild the saved previous
    // statusline from the backup when this folder has none, so undo and chaining still work.
    if (settings.statusLine.command !== ours) {
      if (!existsSync(p.state)) {
        const backup = readState(p.settingsFile + ".usage-harbor-backup");
        const previous = backup && Object.hasOwn(backup, "statusLine") && !isOurs(backup.statusLine) ? backup.statusLine : null;
        writeAtomic(p.state, JSON.stringify({ settingsFile: p.settingsFile, had: previous !== null, previous }));
        if (typeof previous?.command === "string" && previous.command.trim()) writeAtomic(p.previous, previous.command);
        else rmSync(p.previous, { force: true });
      }
      settings.statusLine = { ...settings.statusLine, command: ours };
      saveSettings(p.settingsFile, settings, text);
    }
    return status({ claudeDir, dataDir });
  }

  const had = Object.hasOwn(settings, "statusLine");
  const previous = settings.statusLine;
  writeAtomic(p.state, JSON.stringify({ settingsFile: p.settingsFile, had, previous: had ? previous : null }));
  if (typeof previous?.command === "string" && previous.command.trim()) writeAtomic(p.previous, previous.command);
  else rmSync(p.previous, { force: true });

  const backup = p.settingsFile + ".usage-harbor-backup";
  // A fresh backup on every fresh install, so undo never falls back to a statusline from an older install.
  if (text !== null) copyFileSync(p.settingsFile, backup);
  else if (text === null) mkdirSync(claudeDir, { recursive: true });
  const kept = previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {};
  settings.statusLine = { ...kept, type: "command", command: ours };
  saveSettings(p.settingsFile, settings, text);
  return status({ claudeDir, dataDir });
}

function uninstall({ claudeDir, dataDir }) {
  const p = paths({ claudeDir, dataDir });
  const { settings, text, error } = readSettings(p.settingsFile);
  if (error) return { installed: false, previous: null, settingsFile: p.settingsFile, error };
  // Only our own value is replaced; a status line the user set since then stays as it is.
  if (text !== null && isOurs(settings.statusLine)) {
    let state = readState(p.state);
    if (!state) {
      const backup = readState(p.settingsFile + ".usage-harbor-backup");
      state = backup && Object.hasOwn(backup, "statusLine") && !isOurs(backup.statusLine) ? { had: true, previous: backup.statusLine } : { had: false };
    }
    if (state.had) settings.statusLine = state.previous;
    else delete settings.statusLine;
    saveSettings(p.settingsFile, settings, text);
  }
  rmSync(p.state, { force: true });
  rmSync(p.previous, { force: true });
  return status({ claudeDir, dataDir });
}

module.exports = { status, install, uninstall, readLatest, writeLine, normalizePayload, MARKER };
