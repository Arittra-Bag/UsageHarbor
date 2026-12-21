"use strict";

// What a run would cost before it starts, from token counts per call. price is always createPricer's function, so prices
// the owner typed apply. Every call is priced on its own, never the total, so long prompt tiers apply as they do on a bill.
const { lookup } = require("./pricing.cjs");
const { usualSession } = require("./planner.cjs");

const NAMES = { input: "input tokens", cached: "tokens read from the cache", cacheWrite: "tokens written to the cache", cacheWrite1h: "tokens written for 1 hour", output: "output tokens" };
const tokens = value => value.toLocaleString("en-US");
const sum = (list, of) => list.reduce((total, item) => total + of(item), 0);

function checkCounts({ calls = 1, input, cached = 0, cacheWrite = 0, cacheWrite1h = 0, output = 0 }) {
  if (!Number.isSafeInteger(calls) || calls < 1) throw new Error("Type the number of calls as a whole number, 1 or more.");
  for (const [name, value] of Object.entries({ input, cached, cacheWrite, cacheWrite1h, output })) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Type the ${NAMES[name]} as a whole number, 0 or more.`);
  }
  if (cached + cacheWrite > input) throw new Error("Tokens read from and written to the cache cannot add up to more than the input tokens.");
  if (cacheWrite1h > cacheWrite) throw new Error("Tokens written for 1 hour cannot be more than the tokens written to the cache.");
}

// Whether a price the owner typed sets this model's cost.
const typedPrice = (model, { price }) => price.custom(model);

// The dollar cost of one call, or null when the model has no known price.
function callCost({ model, input, cached = 0, cacheWrite = 0, cacheWrite1h = 0, output = 0 }, price) {
  checkCounts({ input, cached, cacheWrite, cacheWrite1h, output });
  return price({ model, input, cached, cacheWrite, cacheWrite1h, output }).cost;
}

function estimate({ model, calls, input, cached = 0, cacheWrite = 0, cacheWrite1h = 0, output }, { price, catalog }) {
  if (typeof model !== "string" || !model) throw new Error("Choose a model.");
  const { low, middle, high } = output;
  for (const count of [low, middle, high]) checkCounts({ calls, input, cached, cacheWrite, cacheWrite1h, output: count });
  if (low > middle || middle > high) throw new Error("Output tokens must go up from low to middle to high.");
  const inputTokens = calls * input;
  if (!Number.isSafeInteger(inputTokens) || !Number.isSafeInteger(calls * high)) throw new Error("These numbers are too large to estimate.");
  const base = { model, calls, inputTokens, source: "LiteLLM", fetchedAt: catalog.fetchedAt };
  const call = { model, input, cached, cacheWrite, cacheWrite1h };
  const costs = [low, middle, high].map(count => callCost({ ...call, output: count }, price));
  if (costs.includes(null)) {
    return { ...base, status: "unavailable", low: null, middle: null, high: null, custom: false, assumptions: [], reason: "No price for this model." };
  }
  const custom = typedPrice(model, { price });
  const entry = lookup(catalog.models, model);
  const assumptions = [
    `Every call is the same size: ${tokens(input)} input tokens, with ${tokens(cached)} read from the cache and ${tokens(cacheWrite)} written to it${cacheWrite1h ? `, ${tokens(cacheWrite1h)} of those for 1 hour` : ""}.`,
    `Output length is not known before a run, so low, middle and high use ${tokens(low)}, ${tokens(middle)} and ${tokens(high)} output tokens per call.`,
  ];
  if (!custom && entry?.tiers?.some(tier => tier.above < input)) assumptions.push("Each call is long enough for this model's long prompt price.");
  if (cached && price({ ...call, output: 0 }).saved === 0) assumptions.push("No lower price for cached tokens is known, so they pay the full input price.");
  if (cacheWrite1h && !entry?.cacheWrite1h) assumptions.push("No price for 1 hour cache writes is known, so they pay the standard write price.");
  // The pricer also knows retired models and ids that end in free, and neither is in the list.
  if (!custom && !lookup(catalog.models, model, {})) {
    assumptions.push(entry ? "This model has left the price list, so its last published price is used." : "The provider names this model as free.");
  }
  assumptions.push("Only tokens are counted. Retries, fast mode, regional prices, batch discounts and paid tools are left out.");
  return { ...base, status: "estimated", low: calls * costs[0], middle: calls * costs[1], high: calls * costs[2], custom, assumptions, reason: null };
}

// Session totals and calls without counts say nothing about the size of one call.
const counted = ({ row }) => row.granularity !== "session" && Number.isSafeInteger(row.input) && Number.isSafeInteger(row.output);

// The usual session of one tool as average counts per call, or null with too few sessions. rows are { t, row }, as usualSession takes.
function starting(rows) {
  const calls = rows.filter(counted);
  const usual = usualSession(calls)?.rows;
  if (!usual) return null;
  const average = name => Math.round(sum(usual, row => row[name] ?? 0) / usual.length);
  const models = new Map();
  for (const { model } of usual) if (model) models.set(model, (models.get(model) ?? 0) + 1);
  const model = [...models].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const sessions = new Map();
  for (const { row } of calls) if (row.session != null) (sessions.get(row.session) ?? sessions.set(row.session, []).get(row.session)).push(row.output);
  const outputs = [...sessions.values()].filter(list => list.length >= 3).map(list => Math.round(sum(list, n => n) / list.length)).sort((a, b) => a - b);
  const percentile = share => outputs[Math.ceil(outputs.length * share) - 1];
  const middle = average("output");
  const input = average("input");
  // Each average is rounded on its own, so the parts are held to the whole.
  const cached = Math.min(average("cached"), input);
  const cacheWrite = Math.min(average("cacheWrite"), input - cached);
  return { model, calls: usual.length, input, cached, cacheWrite, cacheWrite1h: Math.min(average("cacheWrite1h"), cacheWrite),
    output: { low: Math.min(percentile(0.25), middle), middle, high: Math.max(percentile(0.9), middle) } };
}

// The tool with the most calls that has enough sessions, with its rows and what starting makes of them, or null.
function usualTool(calls) {
  const tools = new Map();
  for (const row of calls) {
    const t = Date.parse(row.at);
    if (Number.isFinite(t)) (tools.get(row.source) ?? tools.set(row.source, []).get(row.source)).push({ t, row });
  }
  for (const [tool, rows] of [...tools].sort((a, b) => b[1].length - a[1].length)) {
    const start = starting(rows);
    if (start) return { tool, rows, start };
  }
  return null;
}

module.exports = { callCost, checkCounts, estimate, starting, typedPrice, usualTool };
