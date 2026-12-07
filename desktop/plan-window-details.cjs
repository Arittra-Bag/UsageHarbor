"use strict";

function windowRunOut(window, start, measuredMs, nowMs, includeElapsed) {
  const startMs = Date.parse(start);
  const elapsed = measuredMs - startMs;
  if (!start || !window.resetsAt || !(window.usedPercent > 0) || !(elapsed > 0)) return { runOutAt: null };
  const projected = startMs + elapsed * 100 / window.usedPercent;
  if (!(projected < Date.parse(window.resetsAt))) return { runOutAt: null };
  if (projected > nowMs) return { runOutAt: new Date(projected).toISOString() };
  // The desktop summary can mention an elapsed projection without exposing it as a future forecast.
  return includeElapsed ? { runOutAt: null, projectedRunOutPassed: true } : { runOutAt: null };
}

function recordFirstCall(session, firstAt) {
  if (!session.firstCallAt || firstAt < session.firstCallAt) session.firstCallAt = firstAt;
}

module.exports = { windowRunOut, recordFirstCall };
