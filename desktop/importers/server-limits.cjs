"use strict";

const { serverLimitKey } = require("../sources.cjs");
const RESET_DRIFT_MS = 3600000;

function resetMillis(window) {
  const reset = window?.resets_at;
  return Number.isFinite(reset) ? (reset < 1e12 ? reset * 1000 : reset) : NaN;
}

function priorReading(latest, slot, earlier) {
  const window = latest[slot];
  const reset = resetMillis(window);
  const at = Date.parse(latest.at);
  if (!(Number.isFinite(window?.window_minutes) && window.window_minutes > 0 && at < reset)) return undefined;
  const start = reset - window.window_minutes * 60000;
  const sameWindow = earlier.filter(sample => {
    const previous = sample[slot];
    const previousReset = resetMillis(previous);
    return previous?.window_minutes === window.window_minutes && Number.isFinite(previous.used_percent) && previous.used_percent >= 0
      && previousReset > at && Math.abs(previousReset - reset) < RESET_DRIFT_MS && Date.parse(sample.at) >= start;
  });
  // Recent equal percentages coalesce in the ledger. Keep the last change, or the oldest repeat in this window.
  return sameWindow.findLast(sample => sample[slot].used_percent !== window.used_percent) ?? sameWindow[0];
}

// Keep the latest observation and at most one earlier observation for each quota window.
function serverLimitTracker() {
  const recent = new Map();
  return {
    offer(server, value) {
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
