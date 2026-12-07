"use strict";

function parseLimits(output) {
  const rows = JSON.parse(output);
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== "object" || Array.isArray(row)
    || typeof row.unlimited !== "boolean" || typeof row.usedSince !== "boolean"
    || (row.usedPercent !== null && (typeof row.usedPercent !== "number" || !Number.isFinite(row.usedPercent) || row.usedPercent < 0))
    || [row.readAt, row.start, row.resetsAt].some(value => value != null && typeof value !== "string")
    || [row.provider, row.account, row.window, row.kind].some(value => typeof value !== "string"))) throw new TypeError("Invalid limits response.");
  return rows;
}

function formatLimits(rows, now = Date.now()) {
  const stale = row => {
    const at = Date.parse(row.readAt), start = Date.parse(row.start), reset = Date.parse(row.resetsAt);
    return row.usedSince || (Number.isFinite(at) && Number.isFinite(start) && Number.isFinite(reset) && reset > start && now - at > reset - start) || (Number.isFinite(reset) && reset <= now);
  };
  const unknown = rows.some(row => {
    const at = Date.parse(row.readAt), start = Date.parse(row.start), reset = Date.parse(row.resetsAt);
    return !Number.isFinite(at) || !Number.isFinite(start) || !Number.isFinite(reset) || reset <= start;
  });
  const finite = rows.filter(row => !row.unlimited && typeof row.usedPercent === "number" && Number.isFinite(row.usedPercent) && row.usedPercent >= 0);
  const missing = rows.some(row => !row.unlimited && !finite.includes(row));
  const qualifiers = [rows.some(stale) ? "stale" : null, unknown ? "freshness unknown" : null, missing ? "incomplete" : null].filter(Boolean);
  if (!finite.length) return rows.length && !missing
    ? { text: `Usage: unlimited${qualifiers.length ? " (" + qualifiers.join(", ") + ")" : ""}`, tooltip: "All reported limits are unlimited." }
    : rows.some(row => row.kind === "estimate")
      ? { text: "Usage: unavailable (estimate)", tooltip: "Only an estimate is known, and it has no percentage." }
      : { text: "Usage: unavailable", tooltip: "No usable limit reading is available." };
  const row = finite.reduce((a, b) => b.usedPercent > a.usedPercent ? b : a);
  const at = Date.parse(row.readAt);
  if (row.kind === "estimate") qualifiers.unshift("estimate");
  if (row.unverified === true) qualifiers.push("account unknown");
  const identity = [row.provider, row.account, row.window].filter(value => typeof value === "string" && value).join(" / ");
  return { text: `Usage: ${row.usedPercent}%${qualifiers.length ? " (" + qualifiers.join(", ") + ")" : ""}`, tooltip: [identity || "Limit", Number.isFinite(at) ? `Read ${new Date(at).toISOString()}` : "Reading time unavailable", ...qualifiers].join(" · ") };
}

module.exports = { parseLimits, formatLimits };
