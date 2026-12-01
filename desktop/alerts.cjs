"use strict";

// Which limit alerts to send: one per window and level, the highest level crossed, and again only when a higher
// level is crossed. alerted maps a window key to the level already sent. Windows that are gone drop out.
function alertsToSend(limits, thresholds, alerted, labels) {
  const levels = [...thresholds].sort((a, b) => a - b);
  const next = {};
  const send = [];
  for (const [source, label] of labels) {
    for (const window of limits?.[source]?.windows ?? []) {
      if (window.usedPercent == null || !window.resetsAt) continue;
      // The hour, not the second: a reset time that drifts a little between readings is still the same window.
      const hour = Math.floor(Date.parse(window.resetsAt) / 3600000);
      if (!Number.isFinite(hour)) continue;
      const key = `${source}|${window.name}|${hour}`;
      const level = levels.filter(threshold => window.usedPercent >= threshold).at(-1) ?? 0;
      const before = alerted?.[key] ?? 0;
      next[key] = Math.max(before, level);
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
