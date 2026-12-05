"use strict";

const limitPace = {
  even(window, now = Date.now()) {
    const end = Date.parse(window.resetsAt);
    const duration = window.windowMinutes * 60000;
    if (!Number.isFinite(end) || !Number.isFinite(duration) || duration <= 0 || now >= end || now < end - duration) return null;
    return (now - (end - duration)) / duration * 100;
  },
  pool(readings, expected) {
    if (readings.length < 2 || readings.length < expected || readings.some(reading => reading.usedSince)) return [];
    const first = readings[0].windows ?? [];
    return first.flatMap(window => {
      const matches = readings.map(reading => (reading.windows ?? []).find(w => w.name === window.name && w.windowMinutes === window.windowMinutes && w.resetsAt && w.resetsAt === window.resetsAt));
      if (matches.some(w => !w || w.unlimited || !Number.isFinite(w.used) || w.used < 0 || !Number.isFinite(w.entitlement) || w.entitlement <= 0)) return [];
      return [{ name: window.name, used: matches.reduce((sum, w) => sum + w.used, 0), entitlement: matches.reduce((sum, w) => sum + w.entitlement, 0) }];
    });
  }
};
if (typeof module !== "undefined") module.exports = limitPace;
