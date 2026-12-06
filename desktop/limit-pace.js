"use strict";

const limitPace = {
  even(window, now = Date.now()) {
    const end = Date.parse(window.resetsAt);
    const duration = window.windowMinutes * 60000;
    if (!Number.isFinite(end) || !Number.isFinite(duration) || duration <= 0 || now >= end || now < end - duration) return null;
    return (now - (end - duration)) / duration * 100;
  },
  tightest(readings) {
    let best = null;
    for (const reading of readings) for (const window of reading.windows ?? []) {
      if (window.unlimited || !Number.isFinite(window.usedPercent) || window.usedPercent < 0) continue;
      if (!best || window.usedPercent > best.window.usedPercent) best = { reading, window };
    }
    return best;
  },
  monthly(defaultPrice, accounts) {
    const custom = accounts.filter(account => account.monthly != null);
    if (!custom.length) return accounts.length > 1 ? null : defaultPrice ?? null;
    if (accounts.length > 1 && accounts.some(account => !account.seat)) return null;
    const prices = accounts.map(account => account.monthly ?? defaultPrice);
    return prices.some(value => value == null) ? null : prices.reduce((sum, value) => sum + value, 0);
  }
};
if (typeof module !== "undefined") module.exports = limitPace;
