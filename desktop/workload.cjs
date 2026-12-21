"use strict";

// Forecasts what a multi-step agent run costs. Plain arithmetic over a list of stages, with every call priced by
// estimate.cjs. No model call and no network request.
const { callCost, typedPrice } = require("./estimate.cjs");
const { usualSession } = require("./planner.cjs");

const MAX_CALLS = 100000;
const sum = (list, of) => list.reduce((total, item, i) => total + of(item, i), 0);
const whole = (value, least) => Number.isSafeInteger(value) && value >= least;
const share = value => Number.isFinite(value) && value >= 0 && value <= 1;

// Returns the stage's planned calls and input tokens before retries, or throws with a message fit for the window.
function planned({ name, model, calls, repeats, input, growth, output, cacheShare, cacheWriteShare = 0, cacheWrite1hShare = 0, retry }) {
  if (typeof name !== "string" || !name.trim()) throw new Error("Give every stage a name.");
  const need = (ok, text) => { if (!ok) throw new Error(`${name}: ${text}`); };
  need(typeof model === "string" && model, "choose a model.");
  need(whole(calls, 1), "calls must be a whole number of 1 or more.");
  need(whole(repeats, 1), "repeats must be a whole number of 1 or more.");
  need(calls * repeats <= MAX_CALLS, "a stage can have at most 100,000 calls. Lower the calls or the repeats.");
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

function forecastStage(stage, price) {
  const plan = planned(stage);
  const cost = repeatCost(stage, price);
  const tries = attempts(stage.retry);
  const known = cost !== null;
  return { name: stage.name, model: stage.model, ...plan,
    expected: known ? cost * stage.repeats * tries.expected : null,
    worst: known && tries.worst !== null ? cost * stage.repeats * tries.worst : null,
    reason: !known ? `There is no known price for ${stage.model}.`
      : tries.worst === null ? "Retries have no limit, so there is no worst case." : null };
}

function forecast(stages, { price, catalog }) {
  if (!Array.isArray(stages) || !stages.length) throw new Error("Add at least one stage.");
  const rows = stages.map(stage => forecastStage(stage ?? {}, price));
  const inputTokens = sum(rows, row => row.inputTokens);
  if (!Number.isSafeInteger(inputTokens)) throw new Error("That is too many input tokens to count.");
  const total = key => rows.some(row => row[key] === null) ? null : sum(rows, row => row[key]);
  const expected = total("expected");
  const assumptions = [
    "This is an estimate, not a bill.",
    "Every repeat starts again from the starting input.",
    "Running stages side by side does not change the total.",
  ];
  if (stages.some(stage => stage.retry)) assumptions.push("A retry sends the whole call again and costs the same.");
  return { status: expected === null ? "unavailable" : "estimated", stages: rows, calls: sum(rows, row => row.calls), inputTokens,
    expected, worst: total("worst"),
    dominant: expected ? rows.reduce((top, row) => row.expected > top.expected ? row : top).name : null,
    source: "LiteLLM", fetchedAt: catalog.fetchedAt,
    custom: stages.some(stage => typedPrice(stage.model, { price, catalog })), assumptions };
}

// The model most of the calls ran on.
function mainModel(calls) {
  const used = new Map();
  for (const { model } of calls) if (model) used.set(model, (used.get(model) ?? 0) + 1);
  return [...used].reduce((top, item) => item[1] > top[1] ? item : top, [null, 0])[0];
}

function startingStage(name, calls, grows) {
  const model = mainModel(calls);
  if (!model) return null;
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

// Stages that repeat the usual session of one tool, or null with too few sessions. rows are what usualSession takes.
function startingStages(rows) {
  // The same calls the cost estimate counts, so both cards start from the same session.
  const calls = usualSession(rows.filter(({ row }) => row.granularity !== "session" && whole(row.input, 0) && whole(row.output, 0)))?.rows ?? [];
  const main = startingStage("Main agent", calls.filter(call => call.agent !== "subagent"), true);
  // The ledger does not say which subagent made a call, so their separate histories cannot be told apart. They get
  // their average input and no growth.
  const sub = startingStage("Subagents", calls.filter(call => call.agent === "subagent"), false);
  const stages = [main, sub].filter(Boolean);
  return stages.length ? stages : null;
}

module.exports = { MAX_CALLS, forecast, startingStages };
