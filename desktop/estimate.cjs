"use strict";

// What a run would cost before it starts, from token counts per call. price is always createPricer's function, so prices
// the owner typed apply. Every call is priced on its own, never the total, so long prompt tiers apply as they do on a bill.
const { lookup } = require("./pricing.cjs");
const { usualSession } = require("./planner.cjs");

const NAMES = { input: "input tokens", cached: "tokens read from the cache", cacheWrite: "tokens written to the cache", cacheWrite1h: "tokens written for 1 hour", output: "output tokens" };
const tokens = value => value.toLocaleString("en-US");
const sum = (list, of) => list.reduce((total, item) => total + of(item), 0);

function checkCount(value, name, least = 0) {
  if (!Number.isSafeInteger(value) || value < least) throw new Error(`Type the ${name} as a whole number, ${least} or more.`);
}

function checkCounts({ calls = 1, input, cached = 0, cacheWrite = 0, cacheWrite1h = 0, output = 0 }) {
  checkCount(calls, "number of calls", 1);
  for (const [name, value] of Object.entries({ input, cached, cacheWrite, cacheWrite1h, output })) checkCount(value, NAMES[name]);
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

function estimate({ model, calls, input, cached = 0, cacheWrite = 0, cacheWrite1h = 0, output = {} }, { price, catalog }) {
  if (typeof model !== "string" || !model) throw new Error("Choose a model.");
  const { low, middle, high } = output;
  // calls and each output are checked here too, as checkCounts reads a missing one as its default.
  checkCount(calls, "number of calls", 1);
  checkCounts({ input, cached, cacheWrite, cacheWrite1h });
  for (const [name, count] of Object.entries({ low, middle, high })) checkCount(count, `${name} output tokens`);
  if (low > middle || middle > high) throw new Error("Output tokens must go up from low to middle to high.");
  const inputTokens = calls * input;
  if (!Number.isSafeInteger(inputTokens) || !Number.isSafeInteger(calls * high)) throw new Error("These numbers are too large to estimate.");
  const listed = Boolean(lookup(catalog.models, model, {}));
  const base = { model, calls, inputTokens, source: "LiteLLM", fetchedAt: catalog.fetchedAt, listed };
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
  // The prices one call pays, as costOf and the pricer pick them.
  const tier = custom ? null : entry?.tiers?.filter(item => item.above < input).at(-1);
  const rates = { ...entry, ...tier };
  if (tier) assumptions.push("Each call is long enough for this model's long prompt price.");
  if (cached && price({ ...call, output: 0 }).saved === 0) assumptions.push("No lower price for cached tokens is known, so they pay the full input price.");
  if (cacheWrite && rates.cacheWrite === undefined) assumptions.push("No cache write price is known, so tokens written to the cache pay the normal input price.");
  else if (cacheWrite1h && rates.cacheWrite1h === undefined) assumptions.push("No price for 1 hour cache writes is known, so they pay the standard write price.");
  // The pricer also knows retired models and ids that end in free, and neither is in the list.
  if (!custom && !listed) {
    assumptions.push(entry ? "This model has left the price list, so its last published price is used." : "The provider names this model as free.");
  }
  if (custom && !listed && cacheWrite && rates.cacheWrite !== undefined) assumptions.push("This model has left the price list, so cache writes use its last published price.");
  assumptions.push("Only tokens are counted. Retries, fast mode, regional prices, batch discounts and paid tools are left out.");
  return { ...base, status: "estimated", low: calls * costs[0], middle: calls * costs[1], high: calls * costs[2], custom, assumptions, reason: null };
}

// Session totals and calls without counts say nothing about the size of one call.
const counted = ({ row }) => row.granularity !== "session" && Number.isSafeInteger(row.input) && Number.isSafeInteger(row.output);

const isMain = row => row.agent !== "subagent";

function gapReason(calls, mixed, recorded, price) {
  const without = fields => sum(calls, row => price({ ...row, ...fields }).cost ?? 0);
  const all = without({});
  const middle = (calls.length - 1) / 2;
  const grew = calls.reduce((total, row, i) => total + (i - middle) * row.input, 0) > 0;
  return {
    extras: [["speed", "fast mode"], ["geo", "regional prices"]].filter(([field]) => without({ [field]: null }) !== all).map(([, name]) => name),
    // Priced call by call without those extras, the session comes back to what was recorded.
    followed: (mixed || grew) && Math.abs(without({ speed: null, geo: null }) - recorded) <= recorded * 0.05,
  };
}

// The main agent's calls in the usual session of one tool, as average counts per call, or null with too few sessions.
// rows are { t, row }, as usualSession takes. models names every model the main agent used there, the one these counts are priced on first.
// recorded is what those calls were logged at: { cost, other, unnamed, unpriced }, with a null cost when none has a price
// and how many ran on another model, name no model or have no price.
// subagents is what they added in that session: { calls, cost, unpriced }, with a null cost when none has a price.
// With price, gap says why recorded can be far from the estimate. extras names what these calls paid for that no estimate
// counts. followed is true when growing history or several models is the reason, which the workload forecast follows.
function starting(rows, price) {
  const led = new Set(rows.filter(item => counted(item) && isMain(item.row)).map(({ row }) => row.session));
  const calls = rows.filter(item => counted(item) && led.has(item.row.session));
  const session = usualSession(calls)?.rows;
  if (!session) return null;
  const usual = session.filter(isMain);
  const average = name => Math.round(sum(usual, row => row[name] ?? 0) / usual.length);
  const missing = usual.filter(row => row.cost == null).length;
  // By cost, or by calls once any call has no price, as cost would then pick a barely used model that has one.
  const used = new Map();
  for (const { model, cost } of usual) if (model) {
    const item = used.get(model) ?? used.set(model, { cost: 0, calls: 0 }).get(model);
    item.cost += cost ?? 0;
    item.calls++;
  }
  const models = [...used].sort(([, a], [, b]) => (missing ? 0 : b.cost - a.cost) || b.calls - a.calls).map(([model]) => model);
  const unnamed = usual.filter(row => !row.model).length;
  const recorded = { cost: missing === usual.length ? null : sum(usual, row => row.cost ?? 0), other: usual.length - unnamed - (used.get(models[0])?.calls ?? 0), unnamed, unpriced: missing };
  const gap = price && !missing ? gapReason(usual, models.length > 1, recorded.cost, price) : { extras: [], followed: false };
  const added = session.filter(row => !isMain(row));
  const unpriced = added.filter(row => row.cost == null).length;
  const subagents = added.length ? { calls: added.length, cost: unpriced === added.length ? null : sum(added, row => row.cost ?? 0), unpriced } : null;
  const sessions = new Map();
  for (const { row } of calls) if (row.session != null && isMain(row)) (sessions.get(row.session) ?? sessions.set(row.session, []).get(row.session)).push(row.output);
  const outputs = [...sessions.values()].filter(list => list.length >= 3).map(list => Math.round(sum(list, n => n) / list.length)).sort((a, b) => a - b);
  const middle = average("output");
  const percentile = share => outputs[Math.ceil(outputs.length * share) - 1] ?? middle;
  const input = average("input");
  // Each average is rounded on its own, so the parts are held to the whole.
  const cached = Math.min(average("cached"), input);
  const cacheWrite = Math.min(average("cacheWrite"), input - cached);
  return { model: models[0] ?? null, calls: usual.length, input, cached, cacheWrite, cacheWrite1h: Math.min(average("cacheWrite1h"), cacheWrite),
    output: { low: Math.min(percentile(0.25), middle), middle, high: Math.max(percentile(0.9), middle) }, models, recorded, subagents, ...(price && { gap }) };
}

// A folder can hold several accounts, and several folders one. Calls that name no account belong to their folder's own.
function accountsOf(rows) {
  const folders = new Map();
  for (const { row } of rows) {
    const folder = row.account ?? "";
    const seats = folders.get(folder) ?? folders.set(folder, new Set()).get(folder);
    if (row.seat) seats.add(row.seat);
  }
  return new Set([...folders].flatMap(([folder, seats]) => seats.size ? [...seats] : [`folder:${folder}`])).size;
}

// The tool with the most calls that count and enough sessions, with its rows, how many accounts they came from and what
// starting makes of them, or null.
function usualTool(calls, price) {
  const tools = new Map();
  for (const row of calls) {
    const t = Date.parse(row.at);
    if (Number.isFinite(t) && counted({ row })) (tools.get(row.source) ?? tools.set(row.source, []).get(row.source)).push({ t, row });
  }
  for (const [tool, rows] of [...tools].sort((a, b) => b[1].length - a[1].length)) {
    const start = starting(rows, price);
    if (start) return { tool, rows, accounts: accountsOf(rows), start };
  }
  return null;
}

module.exports = { callCost, checkCounts, estimate, starting, typedPrice, usualTool };
