"use strict";

// A reset time drifts by seconds between readings. The shortest window lasts 5 hours, so a saved reset time within an
// hour of this one is the same window, and a new window always resets further away.
const SAME_WINDOW = 3600000;

// Which limit alerts to send: one per window and level, the highest level crossed, and again only when a higher
// level is crossed. alerted maps source|window|reset time in ms to the level already sent. Windows that are gone drop out.
function alertsToSend(limits, thresholds, alerted, labels) {
  const levels = [...thresholds].sort((a, b) => a - b);
  const next = {};
  const send = [];
  for (const [source, label] of labels) {
    for (const window of limits?.[source]?.windows ?? []) {
      if (window.usedPercent == null || !window.resetsAt) continue;
      const resets = Date.parse(window.resetsAt);
      if (!Number.isFinite(resets)) continue;
      const prefix = `${source}|${window.name}|`;
      const same = Object.keys(alerted ?? {}).find(key => key.startsWith(prefix) && Math.abs(Number(key.slice(prefix.length)) - resets) < SAME_WINDOW);
      const level = levels.filter(threshold => window.usedPercent >= threshold).at(-1) ?? 0;
      const before = same ? alerted[same] : 0;
      // Saved under the newest reset time, so slow drift never adds up to a new window.
      next[prefix + resets] = Math.max(before, level);
      if (level > before) send.push({ source, label, window, level });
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
