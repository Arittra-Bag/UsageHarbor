"use strict";

function parseLimits(output) {
  const rows = JSON.parse(output);
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== "object" || Array.isArray(row))) throw new TypeError("Invalid limits response.");
  return rows;
}

function formatLimits(rows, now = Date.now()) {
  const stale = row => {
    const at = Date.parse(row.readAt), start = Date.parse(row.start), reset = Date.parse(row.resetsAt);
    return row.usedSince || (Number.isFinite(at) && Number.isFinite(start) && Number.isFinite(reset) && now - at > reset - start) || (Number.isFinite(reset) && reset <= now);
  };
  const finite = rows.filter(row => !row.unlimited && typeof row.usedPercent === "number" && Number.isFinite(row.usedPercent) && row.usedPercent >= 0 && row.usedPercent <= 100);
  const missing = rows.some(row => !row.unlimited && !finite.includes(row));
  if (!finite.length) return rows.length && !missing
    ? { text: `Usage: unlimited${rows.some(stale) ? " (stale)" : ""}`, tooltip: "All reported limits are unlimited." }
    : { text: "Usage: unavailable", tooltip: "No usable limit reading is available." };
  const row = finite.reduce((a, b) => b.usedPercent > a.usedPercent ? b : a);
  const at = Date.parse(row.readAt);
  const qualifiers = [row.kind === "estimate" ? "estimate" : null, rows.some(stale) ? "stale" : null, missing ? "incomplete" : null].filter(Boolean);
  const identity = [row.provider, row.account, row.window].filter(value => typeof value === "string" && value).join(" / ");
  return { text: `Usage: ${row.usedPercent}%${qualifiers.length ? ` (${qualifiers.join(", ")})` : ""}`, tooltip: [identity || "Limit", Number.isFinite(at) ? `Read ${new Date(at).toISOString()}` : "Reading time unavailable", ...qualifiers].join(" · ") };
}

module.exports = { parseLimits, formatLimits };
