"use strict";

function codexCheckInterval(choice, windows, recent, firstAlert, battery) {
  if (choice === "hour") return 3600000;
  if (choice === "15min") return 900000;
  const highest = Math.max(0, ...windows.map(window => window.usedPercent ?? 0));
  const interval = highest >= 90 ? 300000 : recent || highest >= firstAlert ? 900000 : 3600000;
  return battery ? Math.max(900000, interval) : interval;
}

function codexCheckDelay(startedAt, now, interval, battery) {
  if (startedAt == null) return 0;
  return Math.max(0, startedAt + Math.max(interval, battery ? 900000 : 300000) - now);
}

function codexLatestStart(startedAt, seat, starts) {
  const shared = seat ? starts.get(seat) : null;
  return startedAt == null ? shared ?? null : Math.max(startedAt, shared ?? startedAt);
}

module.exports = { codexCheckInterval, codexCheckDelay, codexLatestStart };
