"use strict";
// Passive reads of two undocumented Claude usage snapshots. Any unexpected shape gives null, never a throw.
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

// [key in ~/.claude.json, key in the desktop app history, window name, window minutes]
const WINDOWS = [["five_hour", "fh", "5 hour", 300], ["seven_day", "sd", "weekly", 10080]];
const finite = value => typeof value === "number" && Number.isFinite(value);
const percent = value => finite(value) && value >= 0 ? value : null;
const iso = ms => new Date(ms).toISOString();

// Only the cachedUsageUtilization key is used, because the rest of the file holds account details.
function readClaudeCache(settingsFile) {
  try {
    const cache = JSON.parse(readFileSync(settingsFile, "utf8")).cachedUsageUtilization;
    const windows = WINDOWS.flatMap(([key, , name, windowMinutes]) => {
      const window = cache.utilization[key];
      const usedPercent = percent(window?.utilization);
      if (usedPercent === null) return [];
      // A real file had a null five_hour resets_at, so a missing reset time is normal.
      const resetsAt = typeof window.resets_at === "string" && Date.parse(window.resets_at) ? iso(Date.parse(window.resets_at)) : null;
      return [{ name, usedPercent, resetsAt, windowMinutes }];
    });
    if (!windows.length || !(finite(cache.fetchedAtMs) && cache.fetchedAtMs > 0)) return null;
    return { origin: "claude-cache", observedAt: iso(cache.fetchedAtMs), windows };
  } catch {
    return null;
  }
}

// Samples carry no reset times. The org id says which account the newest one is from.
function readClaudeAppHistory(options) {
  try {
    const { home, platform = process.platform } = options;
    const base = platform === "darwin" ? join(home, "Library", "Application Support")
      : platform === "win32" ? join(home, "AppData", "Roaming") : join(home, ".config");
    const { samples } = JSON.parse(readFileSync(join(base, "Claude", "plan-usage-history.json"), "utf8"));
    // Newest by time, since the order of samples is not documented.
    const latest = samples.filter(sample => finite(sample?.t) && sample.t > 0 && sample.u && typeof sample.u === "object")
      .reduce((best, sample) => !best || sample.t > best.t ? sample : best, null);
    const windows = WINDOWS.flatMap(([, key, name, windowMinutes]) => {
      const usedPercent = percent(latest?.u[key]);
      return usedPercent === null ? [] : [{ name, usedPercent, resetsAt: null, windowMinutes }];
    });
    return windows.length ? { origin: "claude-app", observedAt: iso(latest.t), org: (typeof latest.org === "string" && latest.org) || null, windows } : null;
  } catch {
    return null;
  }
}

module.exports = { readClaudeCache, readClaudeAppHistory };
