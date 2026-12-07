"use strict";

const { serverLimitKey } = require("../sources.cjs");
const RESET_DRIFT_MS = 3600000;

function resetMillis(window) {
  const reset = window?.resets_at;
  return Number.isFinite(reset) ? new Date(reset < 1e12 ? reset * 1000 : reset).getTime() : NaN;
}

function validWindow(window) {
  const minutes = window?.window_minutes;
  const used = window?.used_percent;
  return Number.isFinite(used) && used >= 0 && Number.isFinite(minutes) && minutes > 0
    && Number.isFinite(new Date(resetMillis(window) - minutes * 60000).getTime());
}

function priorReading(latest, slot, earlier) {
  const window = latest[slot];
  const reset = resetMillis(window);
  const at = Date.parse(latest.at);
  if (!(at < reset)) return undefined;
  const start = reset - window.window_minutes * 60000;
  const sameWindow = earlier.filter(sample => {
    const previous = sample[slot];
    const previousReset = resetMillis(previous);
    return previous?.window_minutes === window.window_minutes && previousReset > at
      && Math.abs(previousReset - reset) < RESET_DRIFT_MS && Date.parse(sample.at) >= start;
  });
  // Recent equal percentages coalesce in the ledger. Keep the last change, or the oldest repeat in this window.
  return sameWindow.findLast(sample => sample[slot].used_percent !== window.used_percent) ?? sameWindow[0];
}

// Keep the latest observation and at most one earlier observation for each quota window.
function serverLimitTracker() {
  const recent = new Map();
  return {
    offer(server, value) {
      // Keep a malformed observation from evicting valid quota history before the ledger sees it.
      if (typeof value.at !== "string" || !Number.isFinite(Date.parse(value.at)) || !validWindow(value.primary)
        || (value.secondary != null && !validWindow(value.secondary))) return;
      const earlier = (recent.get(server) ?? []).filter(sample => sample.at !== value.at);
      earlier.push({ ...value, server });
      earlier.sort((a, b) => a.at.localeCompare(b.at));
      const latest = earlier.pop();
      const prior = new Set([priorReading(latest, "primary", earlier), priorReading(latest, "secondary", earlier)]);
      recent.set(server, [...earlier.filter(sample => prior.has(sample)), latest]);
    },
    take() {
      const samples = [...recent.values()].flat();
      recent.clear();
      return samples;
    },
  };
}

function serverAlertRows(serverLimits, names) {
  return names.flatMap(([source, name]) => (serverLimits[source] ?? []).map(reading => [
    serverLimitKey(source, reading.server), `${name} on ${reading.label}`, reading,
  ]));
}

module.exports = { serverLimitTracker, serverAlertRows };
