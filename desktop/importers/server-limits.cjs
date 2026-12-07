"use strict";

const { serverLimitKey } = require("../sources.cjs");

// Keep the two newest distinct samples per server so one import can establish a pace warning.
function serverLimitTracker() {
  const recent = new Map();
  return {
    offer(server, value) {
      const samples = recent.get(server) ?? [];
      recent.set(server, [...samples.filter(sample => sample.at !== value.at), { ...value, server }]
        .sort((a, b) => a.at.localeCompare(b.at)).slice(-2));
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
