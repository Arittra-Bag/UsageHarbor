"use strict";

const { lookup } = require("./pricing.cjs");

const RESPONSE_SOURCES = new Set(["claude-code", "openclaude", "qwen", "gemini", "amp", "mux", "command-code",
  "openclaw", "mimo-code", "kilo-cli", "zcode", "devin-cli", "cline", "copilot",
  "deepseek-harness", "jcode"]);

// These thresholds describe measured usage, not the difficulty or quality of the work.
function logAdvice(calls, prices, now, level, pricer) {
  const groups = new Map();
  for (const row of calls) {
    const time = Date.parse(row.at);
    if (!row.session || !RESPONSE_SOURCES.has(row.source) || row.granularity === "session" || !Number.isFinite(time)
      || time < now - 14 * 86400000 || time > now) continue;
    const price = lookup(prices, row.model);
    const kinds = [];
    const inputPrice = pricer ? pricer({ model: row.model, input: 1, output: 0 })?.cost * 1e6 : price?.input;
    if (inputPrice >= 5 && row.output > 0 && row.output <= 32) kinds.push("tiny-output");
    // A positive cached count proves the source reported cache reuse. Zero can also mean the field was absent.
    const reusableInput = row.input - (row.cacheWrite ?? 0);
    if (reusableInput >= 1024 && row.cached > 0 && row.cached < reusableInput / 2) kinds.push("low-cache");
    for (const kind of kinds) {
      const list = groups.get(kind) ?? [];
      list.push(row);
      groups.set(kind, list);
    }
  }
  return [...groups].map(([kind, rows]) => ({
    kind, count: rows.length, cost: rows.some(row => row.cost != null) ? rows.reduce((sum, row) => sum + (row.cost ?? 0), 0) : null,
    unpriced: rows.some(row => row.cost == null),
    sessions: [...new Map(rows.map(row => [JSON.stringify([row.source, row.session]),
      { id: row.session, source: row.source, folder: row.project, input: 0, cached: 0, output: 0, cost: 0 }])).values()],
  }));
}

module.exports = { logAdvice };
