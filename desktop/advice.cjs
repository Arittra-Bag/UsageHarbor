"use strict";

const { lookup } = require("./pricing.cjs");

const RESPONSE_SOURCES = new Set(["claude-code", "openclaude", "qwen", "gemini", "amp", "mux", "command-code",
  "openclaw", "mimo-code", "kilo-cli", "zcode", "devin-cli", "cline", "copilot",
  "deepseek-harness", "jcode"]);

const LEVELS = { fewer: [0.35, 16, 10], balanced: [0.5, 32, 5], more: [0.65, 64, 2.5] };

// The fallback follows https://platform.openai.com/docs/guides/prompt-caching.
const cacheMinimum = price => Number.isSafeInteger(price?.minCacheTokens) && price.minCacheTokens > 0 ? price.minCacheTokens : 1024;

// These thresholds describe measured usage, not the difficulty or quality of the work.
function logAdvice(calls, prices, now, level, pricer) {
  if (level === "off") return [];
  const [reuse, tiny, expensive] = Object.hasOwn(LEVELS, level) ? LEVELS[level] : LEVELS.balanced;
  const groups = new Map();
  for (const row of calls) {
    const time = Date.parse(row.at);
    if (!row.session || !RESPONSE_SOURCES.has(row.source) || row.granularity === "session" || !Number.isFinite(time)
      || time < now - 14 * 86400000 || time > now) continue;
    const price = lookup(prices, row.model);
    const kinds = [];
    const input = Math.max(row.input || 0, 1);
    const inputPrice = pricer
      ? pricer({ model: row.model, input, output: 0, speed: row.speed, geo: row.geo })?.cost * 1e6 / input
      : price?.input;
    if (inputPrice >= expensive - Number.EPSILON * expensive && row.output > 0 && row.output <= tiny) kinds.push("tiny-output");
    // A positive cached count proves the source reported cache reuse. Zero can also mean the field was absent.
    const reusableInput = row.input - (row.cacheWrite ?? 0);
    const minimum = cacheMinimum(price);
    if (reusableInput >= minimum && row.cached > 0 && row.cached < reusableInput * reuse) kinds.push("low-cache");
    for (const kind of kinds) {
      const list = groups.get(kind) ?? [];
      list.push(row);
      groups.set(kind, list);
    }
  }
  return [...groups].map(([kind, rows]) => ({
    kind, thresholds: kind === "tiny-output" ? { output: tiny, inputPrice: expensive }
      : { reuse, minimums: [...new Set(rows.map(row => cacheMinimum(lookup(prices, row.model))))].sort((a, b) => a - b) },
    count: rows.length, cost: rows.some(row => row.cost != null) ? rows.reduce((sum, row) => sum + (row.cost ?? 0), 0) : null,
    unpriced: rows.some(row => row.cost == null),
    sessions: [...new Map(rows.map(row => [JSON.stringify([row.source, row.session]),
      { id: row.session, source: row.source, folder: row.project, input: 0, cached: 0, output: 0, cost: 0 }])).values()],
  }));
}

module.exports = { logAdvice };
