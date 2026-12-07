"use strict";

const limitHeadline = {
  summarize({ limitSources = {}, limits = {}, accounts = [], staleLimits = {}, serverLimits = {}, updatedAt }) {
    const known = new Set(), current = new Set(), projections = new Map();
    const now = Date.parse(updatedAt);
    let closest = null, first = null;

    for (const kind of Object.keys(limitSources ?? {})) {
      const limit = limits[kind];
      const top = limit?.kind === "actual" && limit.server == null ? limit : null;
      const stale = staleLimits[kind] ?? [];
      const defaultSeat = top?.seat ?? stale.find(reading => reading.isDefault && reading.server == null)?.seat;
      const homes = accounts.filter(home => home.kind === kind && (home.isDefault || home.added !== false));
      let defaultId;
      for (const [index, home] of homes.entries()) {
        const ids = (home.seats ?? []).map(seat => `${kind}:seat:${seat.seat}`);
        if (!ids.length) ids.push(home.isDefault && !defaultId && defaultSeat ? `${kind}:seat:${defaultSeat}` : `${kind}:home:${index}`);
        for (const id of ids) known.add(id);
        if (home.isDefault) defaultId ??= ids[0];
      }
      defaultId ??= defaultSeat ? `${kind}:seat:${defaultSeat}` : `${kind}:default`;
      const isDefaultReading = reading => reading.server == null && (reading.isDefault === true
        || Boolean(top && (reading.seat ?? null) === (top.seat ?? null)));
      const accountId = reading => reading.server != null ? `${kind}:server:${reading.server}`
        : !reading.seat || isDefaultReading(reading) ? defaultId : `${kind}:seat:${reading.seat}`;

      if (limit?.kind === "estimate") known.add(accountId(limit));
      for (const reading of stale) known.add(accountId(reading));
      const readings = limit?.bySeat?.length ? limit.bySeat : limit?.kind === "actual" ? [limit] : [];
      for (const reading of [...readings, ...(serverLimits[kind] ?? [])]) {
        const id = accountId(reading);
        const isDefault = isDefaultReading(reading);
        known.add(id);
        if (reading.kind && reading.kind !== "actual") continue;
        for (const window of reading.windows ?? []) {
          const reset = Date.parse(window.resetsAt);
          if (reset <= now) continue;
          const measured = Number.isFinite(window.usedPercent) && window.usedPercent >= 0;
          // A projection can coincide with a fresh measurement that is already at 100%.
          const elapsed = Boolean(window.projectedRunOutPassed && measured && window.usedPercent < 100);
          const snapshot = Boolean(reading.usedSince || elapsed);
          if (!snapshot && (measured || window.unlimited)) current.add(id);
          if (window.unlimited || !measured) continue;

          const time = Date.parse(window.runOutAt);
          const runOutAt = !snapshot && window.usedPercent > 0 && window.usedPercent < 100
            && Number.isFinite(time) && !(time <= now) && !(time >= reset) ? window.runOutAt : null;
          const match = { id, kind, reading, window, isDefault, snapshot, elapsed, resetsAt: Number.isFinite(reset) ? window.resetsAt : null, runOutAt };
          if (!closest || window.usedPercent > closest.window.usedPercent) closest = match;
          if (!runOutAt) continue;
          const projection = { ...match, time };
          if (time < (projections.get(id)?.time ?? Infinity)) projections.set(id, projection);
          if (time < (first?.time ?? Infinity)) first = projection;
        }
      }
    }
    const closestRunOut = projections.get(closest?.id) ?? null;
    const earliest = first && first.time < (closestRunOut?.time ?? Infinity) ? first : null;
    return { closest, closestRunOut, earliest, current: current.size, total: known.size };
  }
};
if (typeof module !== "undefined") module.exports = limitHeadline;
