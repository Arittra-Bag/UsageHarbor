"use strict";

// A reset time drifts by seconds between readings. The shortest window lasts 5 hours, so a saved reset time within an
// hour of this one is the same window, and a new window always resets further away.
const SAME_WINDOW = 3600000;

// Which limit alerts to send: one per window and level, the highest level crossed, and again only when a higher
// level is crossed. alerted maps source|window|reset time in ms to the level already sent, with the seat after the
// source for another account's reading, so two seats of one tool alert on their own. Windows that are gone drop out.
function alertsToSend(limits, thresholds, alerted, labels, runOut = false, enabled = true, hasReadings = () => true) {
  const levels = [...thresholds].sort((a, b) => a - b);
  const next = {};
  const send = [];
  for (const [source, label] of labels) {
    const original = limits?.[source];
    const limit = original?.bySeat?.some(reading => reading.unverified)
      ? { ...original, bySeat: original.bySeat.filter(reading => !reading.unverified), windows: [] } : original;
    // bySeat holds one reading per account, the default account's among them. A limit without it is one reading.
    for (const { seat = null, windows, usedSince } of limit?.bySeat?.length ? limit.bySeat : [{ windows: limit?.windows ?? [], usedSince: limit?.usedSince }]) {
      for (const window of windows) {
        recordWindow({ source, label, seat, window, usedSince, defaultSeat: limit.seat }, { levels, alerted, next, send, runOut, enabled, hasReadings });
      }
    }
  }
  return { send, alerted: next };
}

function recordWindow({ source, label, seat, window, usedSince, defaultSeat }, { levels, alerted, next, send, runOut, enabled, hasReadings }) {
  if (window.usedPercent == null || !window.resetsAt) return;
  const resets = Date.parse(window.resetsAt);
  if (!Number.isFinite(resets)) return;
  // The default seat keeps the old key, so its alerts are not repeated after an upgrade.
  const prefix = `${source}|${seat && seat !== defaultSeat ? seat + "|" : ""}${window.name}|`;
  const same = Object.keys(alerted ?? {}).find(key => key.startsWith(prefix) && Math.abs(Number(key.slice(prefix.length)) - resets) < SAME_WINDOW);
  let level = 0;
  const fraction = enabled === "early" ? 0.05 : 0.1;
  if (enabled !== false && enabled !== "off" && runOut && !usedSince && Number.isFinite(window.windowMinutes) && window.windowMinutes > 0
    && resets - Date.parse(window.runOutAt) >= window.windowMinutes * 60000 * fraction && hasReadings(source, seat, window)) level = 1;
  if (enabled && !runOut) level = levels.findLast(threshold => window.usedPercent >= threshold) ?? 0;
  const before = same ? alerted[same] : 0;
  // Saved under the newest reset time, so slow drift never adds up to a new window.
  next[prefix + resets] = Math.max(before, level);
  if (level > before) send.push({ source, label, seat, window, level, usedSince });
}

function alertTitle({ label, window, runOutOnly }, account = "") {
  return runOutOnly
    ? `${label}${account} ${limitName(window.name)} limit may run out before it resets`
    : `${label}${account} ${limitName(window.name)} limit at ${Math.round(window.usedPercent)}%`;
}

function alertTimeFormatter(now = () => Date.now(), locale, timeZone) {
  const near = new Intl.DateTimeFormat(locale, { weekday: "long", hour: "2-digit", minute: "2-digit", ...(timeZone && { timeZone }) });
  const far = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", ...(timeZone && { timeZone }) });
  return {
    format(value) {
      const date = value instanceof Date ? value : new Date(value);
      return Math.abs(date.getTime() - now()) >= 6 * 86400000 ? far.format(date) : near.format(date);
    },
  };
}

function alertBody({ window, usedSince }, when) {
  return !usedSince && window.runOutAt
    ? `At this pace it runs out ${when.format(new Date(window.runOutAt))}, before it resets ${when.format(new Date(window.resetsAt))}.`
    : `It resets ${when.format(new Date(window.resetsAt))}.`;
}

// Each part of a version counts as a number, so 1.0.10 is newer than 1.0.9.
function isNewer(candidate, current) {
  const a = String(candidate).split(".").map(Number);
  const b = String(current).split(".").map(Number);
  if (a.length !== 3 || a.some(part => !Number.isInteger(part))) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== (b[i] || 0)) return a[i] > (b[i] || 0);
  return false;
}

// The installer for this system in a GitHub release, named the way the release workflow names them
// (UsageHarbor-<version>-macOS-arm64.dmg, -Windows-x64.exe, -Ubuntu-amd64.deb). Only a download from this
// repository's releases is returned, so a release can never send the person somewhere else.
const { DOWNLOADS } = require("./updater.cjs");
const SYSTEMS = { darwin: ["macOS", ".dmg"], win32: ["Windows", ".exe"], linux: ["Ubuntu", ".deb"] };
function installerFor(assets, platform, arch) {
  const system = SYSTEMS[platform];
  if (!system || !Array.isArray(assets)) return null;
  const cpu = platform === "linux" && arch === "x64" ? "amd64" : arch;
  return releaseUrl(assets.find(item => typeof item?.name === "string" && item.name.endsWith(`-${system[0]}-${cpu}${system[1]}`)));
}

// The release's SHA256SUMS.txt, which Update and restart checks the installer against.
const sumsFor = assets => (Array.isArray(assets) ? releaseUrl(assets.find(item => item?.name === "SHA256SUMS.txt")) : null);

function releaseUrl(asset) {
  const url = typeof asset?.browser_download_url === "string" ? asset.browser_download_url : "";
  return url.startsWith(DOWNLOADS) && !url.includes("..") ? url : null;
}

// Copilot's monthly window keeps the name its stored readings have, and shows under the name GitHub gives the allowance now.
const limitName = name => name === "premium requests" ? "AI credits" : name;

module.exports = { alertsToSend, alertTitle, alertTimeFormatter, alertBody, limitName, isNewer, installerFor, sumsFor };
