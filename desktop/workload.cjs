"use strict";

// Forecasts what a multi-step agent run costs. Plain arithmetic over a list of stages, with every call priced by
// estimate.cjs. No model call and no network request.
const { callCost, typedPrice } = require("./estimate.cjs");
const { usualSession } = require("./planner.cjs");

const MAX_CALLS = 100000;
const MAX_STARTING = 6;
// Costs closer than this share are the same cost, reached with different rounding.
const SAME = 1e-9;
// Past this difference from the recorded cost, the card shows what the session really cost.
const FAR = 0.05;
const LIMIT = `a forecast covers up to ${MAX_CALLS.toLocaleString("en-US")} calls`;
const LOWER = 'Lower "Calls" or "Repeats in each run".';
const sum = (list, of) => list.reduce((total, item, i) => total + of(item, i), 0);
const whole = (value, least) => Number.isSafeInteger(value) && value >= least;
const share = value => Number.isFinite(value) && value >= 0 && value <= 1;

// Returns the stage's planned calls and input tokens in one run before retries, or throws with a message fit for the window.
function planned({ name, model, calls, repeats, input, growth, output, cacheShare, cacheWriteShare = 0, cacheWrite1hShare = 0, retry }) {
  if (typeof name !== "string" || !name.trim()) throw new Error("Give every stage a name.");
  const need = (ok, text) => { if (!ok) throw new Error(`${name}: ${text}`); };
  need(typeof model === "string" && model, "choose a model.");
  need(whole(calls, 1), "calls must be a whole number of 1 or more.");
  need(whole(repeats, 1), "repeats must be a whole number of 1 or more.");
  need(calls * repeats <= MAX_CALLS, `${LIMIT}. ${LOWER}`);
  need(whole(input, 0), "input of the first call must be a whole number of 0 or more.");
  need(whole(growth, 0), "input each call adds must be a whole number of 0 or more.");
  need(whole(output, 0), "output must be a whole number of 0 or more.");
  need(share(cacheShare), "the share from the cache must be between 0% and 100%.");
  need(share(cacheWriteShare), "the share saved to the cache must be between 0% and 100%.");
  need(cacheShare + cacheWriteShare <= 1, "the shares from the cache and saved to it can add up to at most 100%.");
  need(share(cacheWrite1hShare) && cacheWrite1hShare <= cacheWriteShare, "the share saved for 1 hour cannot be more than the share saved to the cache.");
  if (retry != null) {
    need(share(retry.chance), "the retry chance must be between 0% and 100%.");
    need(retry.cap == null || whole(retry.cap, 0), "the most retries must be a whole number of 0 or more.");
    need(retry.cap != null || retry.chance < 1, "a retry chance of 100% needs a limit on retries, or the calls never end.");
  }
  const inputTokens = repeats * (calls * input + growth * (calls * (calls - 1) / 2));
  need(Number.isSafeInteger(inputTokens), "that is too many input tokens to count.");
  return { calls: calls * repeats, inputTokens };
}

// Expected attempts per call: 1 + p + p^2 up to p^cap with a cap, or 1 / (1 - p) without one.
function attempts(retry) {
  if (retry == null) return { expected: 1, worst: 1 };
  const { chance: p, cap } = retry;
  if (cap == null) return { expected: 1 / (1 - p), worst: null };
  // Rounding must never put the expected count above the worst one.
  return { expected: p === 1 ? 1 + cap : Math.min(1 + cap, (1 - p ** (cap + 1)) / (1 - p)), worst: 1 + cap };
}

// The cost of one repeat, or null when the model has no price. History grows call by call, so each call is priced at
// its own size and can land in a different price tier.
function repeatCost({ model, calls, input, growth, output, cacheShare, cacheWriteShare = 0, cacheWrite1hShare = 0 }, price) {
  const one = tokens => {
    const cached = Math.floor(tokens * cacheShare);
    // Rounding must never make the parts larger than the whole.
    const cacheWrite = Math.min(tokens - cached, Math.floor(tokens * cacheWriteShare));
    const cacheWrite1h = Math.min(cacheWrite, Math.floor(tokens * cacheWrite1hShare));
    return callCost({ model, input: tokens, cached, cacheWrite, cacheWrite1h, output }, price);
  };
  const first = one(input);
  if (first === null || growth === 0) return first === null ? null : first * calls;
  let cost = first;
  for (let i = 1; i < calls; i++) cost += one(input + growth * i);
  return cost;
}

function forecastStage(stage, plan, times, price) {
  const cost = repeatCost(stage, price);
  const tries = attempts(stage.retry);
  const known = cost !== null;
  const repeats = stage.repeats * times;
  return { name: stage.name, model: stage.model, calls: plan.calls * times, inputTokens: plan.inputTokens * times,
    expected: known ? cost * repeats * tries.expected : null,
    worst: known && tries.worst !== null ? cost * repeats * tries.worst : null,
    reason: !known ? `There is no known price for ${stage.model}.`
      : tries.worst === null ? "Retries have no limit, so there is no worst case." : null };
}

// The stage that costs the most, or null when the top two cost the same or nothing costs anything.
function dominant(rows) {
  const [top, next] = [...rows].sort((a, b) => b.expected - a.expected);
  return top.expected > 0 && !(next?.expected >= top.expected * (1 - SAME)) ? top.name : null;
}

// times is how often the whole run happens. Every count is checked before the first call is priced.
function forecast(stages, { price, catalog, times = 1 }) {
  if (!Array.isArray(stages) || !stages.length) throw new Error("Add at least one stage.");
  if (!whole(times, 1)) throw new Error('Type "How many times?" as a whole number, 1 or more.');
  const plans = stages.map(stage => planned(stage ?? {}));
  const calls = sum(plans, plan => plan.calls);
  if (calls > MAX_CALLS) throw new Error(`These stages add up to ${calls.toLocaleString("en-US")} calls, and ${LIMIT}. ${LOWER}`);
  if (calls * times > MAX_CALLS) {
    const most = Math.floor(MAX_CALLS / calls).toLocaleString("en-US");
    throw new Error(`"How many times?" can be at most ${most} here. One run has ${calls.toLocaleString("en-US")} calls, and ${LIMIT}.`);
  }
  const inputTokens = sum(plans, plan => plan.inputTokens) * times;
  if (!Number.isSafeInteger(inputTokens)) throw new Error("That is too many input tokens to count.");
  const rows = stages.map((stage, i) => forecastStage(stage, plans[i], times, price));
  const total = key => rows.some(row => row[key] === null) ? null : sum(rows, row => row[key]);
  const expected = total("expected");
  const assumptions = [
    "This is an estimate, not a bill.",
    "Every repeat starts again from the starting input.",
    "Running stages side by side does not change the total.",
  ];
  if (stages.some(stage => stage.retry)) assumptions.push("A retry sends the whole call again and costs the same.");
  assumptions.push("Only tokens are counted. Fast mode, regional prices, batch discounts and paid tools are left out.");
  return { status: expected === null ? "unavailable" : "estimated", stages: rows, calls: calls * times, inputTokens,
    expected, worst: total("worst"),
    dominant: expected === null ? null : dominant(rows),
    source: "LiteLLM", fetchedAt: catalog.fetchedAt,
    custom: stages.some(stage => typedPrice(stage.model, { price, catalog })), assumptions };
}

// One stage from the calls one agent made on one model, in order. They need not be next to each other: growth is how much
// the input rose from one of these calls to the next.
function startingStage(name, model, calls, grows) {
  const n = calls.length;
  const input = sum(calls, call => call.input);
  const mean = input / n;
  const middle = (n - 1) / 2;
  // A straight line through the inputs, kept level or rising and never starting below 0. Whatever its slope, the
  // starting input is set so the stage sends as many tokens as the session did.
  const slope = grows && n > 1
    ? sum(calls, (call, i) => (i - middle) * (call.input - mean)) / sum(calls, (_, i) => (i - middle) ** 2) : 0;
  const growth = Math.floor(Math.max(0, Math.min(slope, middle ? mean / middle : 0)));
  // In tenths of a percent, which is what the page shows. Together they never pass the whole input.
  const part = (key, most) => input ? Math.min(most, Math.round(sum(calls, call => call[key] ?? 0) / input * 1000)) : 0;
  const cached = part("cached", 1000);
  const write = part("cacheWrite", 1000 - cached);
  return { name, model, calls: n, repeats: 1, input: Math.round(mean - growth * middle), growth,
    output: Math.round(sum(calls, call => call.output) / n),
    cacheShare: cached / 1000, cacheWriteShare: write / 1000, cacheWrite1hShare: part("cacheWrite1h", write) / 1000, retry: null };
}

// The usual session's calls. These are the ones the cost estimate counts, so both cards start from the same session.
function usualCalls(rows) {
  const counted = rows.filter(({ row }) => row.granularity !== "session" && whole(row.input, 0) && whole(row.output, 0));
  const led = new Set(counted.filter(({ row }) => row.agent !== "subagent").map(({ row }) => row.session));
  return usualSession(counted.filter(({ row }) => led.has(row.session)))?.rows ?? null;
}

const recorded = calls => sum(calls, call => call.cost ?? 0);
const unpriced = calls => calls.filter(call => call.cost == null).length;

// Stages that repeat the usual session of one tool, one for each agent and model, or null with too few sessions. rows are
// what usualSession takes. left is what the stages leave out, or null: { calls, cost, unpriced }, with a null cost when
// none has a price. extras names what the session paid for that a forecast does not count. session is { cost, forecast }
// when the forecast of these very stages is too far from what the session was recorded to cost, else null.
function startingStages(rows, { price, catalog }) {
  const calls = usualCalls(rows);
  if (!calls) return null;
  // Not one stage per subagent: the ledger does not say which one made a call, so their separate histories cannot be told
  // apart. They get their average input and no growth.
  const groups = [["Main agent", true], ["Subagents", false]].flatMap(([agent, main]) => {
    const own = calls.filter(call => (call.agent !== "subagent") === main);
    const models = [...new Set(own.map(call => call.model || ""))];
    return models.map(model => ({ model, main, name: models.length > 1 ? `${agent}, ${model || "model unknown"}` : agent, calls: own.filter(call => (call.model || "") === model) }));
  });
  // The costliest first. A cost that is not known comes before them, so it is never the one left out.
  groups.sort((a, b) => (unpriced(b.calls) > 0) - (unpriced(a.calls) > 0) || recorded(b.calls) - recorded(a.calls));
  const cut = groups.splice(MAX_STARTING).flatMap(group => group.calls);
  const stages = groups.sort((a, b) => b.main - a.main || recorded(b.calls) - recorded(a.calls))
    .map(group => startingStage(group.name, group.model, group.calls, group.main));
  const pays = field => calls.some(call => price(call).cost !== price({ ...call, [field]: null }).cost);
  const cost = recorded(calls);
  const expected = unpriced(calls) || groups.some(group => !group.model) ? null : forecast(stages, { price, catalog }).expected;
  return { stages, left: cut.length ? { calls: cut.length, cost: unpriced(cut) === cut.length ? null : recorded(cut), unpriced: unpriced(cut) } : null,
    extras: [["speed", "fast mode"], ["geo", "regional prices"]].filter(([field]) => pays(field)).map(([, name]) => name),
    session: expected !== null && Math.abs(expected - cost) > cost * FAR ? { cost, forecast: expected } : null };
}

module.exports = { MAX_CALLS, forecast, startingStages };
