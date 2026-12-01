"use strict";

// A reset time drifts by seconds between readings. The shortest window lasts 5 hours, so a saved reset time within an
// hour of this one is the same window, and a new window always resets further away.
const SAME_WINDOW = 3600000;

// Which limit alerts to send: one per window and level, the highest level crossed, and again only when a higher
// level is crossed. alerted maps source|window|reset time in ms to the level already sent, with the seat after the
// source for another account's reading, so two seats of one tool alert on their own. Windows that are gone drop out.
function alertsToSend(limits, thresholds, alerted, labels) {
  const levels = [...thresholds].sort((a, b) => a - b);
  const next = {};
  const send = [];
  for (const [source, label] of labels) {
    const limit = limits?.[source];
    // bySeat holds one reading per account, the default account's among them. A limit without it is one reading.
    for (const { seat = null, windows } of limit?.bySeat?.length ? limit.bySeat : [{ windows: limit?.windows ?? [] }]) {
      for (const window of windows) {
        if (window.usedPercent == null || !window.resetsAt) continue;
        const resets = Date.parse(window.resetsAt);
        if (!Number.isFinite(resets)) continue;
        // The default account keeps the 1.x key whether or not its reading names a seat, so an upgrade does not
        // repeat its alerts. The limit's own seat is the default account's.
        const prefix = `${source}|${seat && seat !== limit.seat ? seat + "|" : ""}${window.name}|`;
        const same = Object.keys(alerted ?? {}).find(key => key.startsWith(prefix) && Math.abs(Number(key.slice(prefix.length)) - resets) < SAME_WINDOW);
        const level = levels.filter(threshold => window.usedPercent >= threshold).at(-1) ?? 0;
        const before = same ? alerted[same] : 0;
        // Saved under the newest reset time, so slow drift never adds up to a new window.
        next[prefix + resets] = Math.max(before, level);
        if (level > before) send.push({ source, label, seat, window, level });
      }
    }
  }
  return { send, alerted: next };
}

// Each part of a version counts as a number, so 1.0.10 is newer than 1.0.9.
function isNewer(candidate, current) {
  const a = String(candidate).split(".").map(Number);
  const b = String(current).split(".").map(Number);
  if (a.length !== 3 || a.some(part => !Number.isInteger(part))) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== (b[i] || 0)) return a[i] > (b[i] || 0);
  return false;
}

module.exports = { alertsToSend, isNewer };
