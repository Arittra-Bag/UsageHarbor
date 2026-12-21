"use strict";

// Resource Planner. app.js calls every function in plannerCards when the page opens, and never on a refresh. A card's
// file adds its own.
const plannerCards = [];

// Fills a card's model list with every priced model. selected stays in the list even when it has no price.
function fillPlannerModels(picker, selected) {
  const { compareModelOptions: models = [], compareModelProviders: providers = {} } = state?.settings ?? {};
  const groups = new Map();
  for (const model of models) {
    const provider = providers[model] ? providerName(providers[model]) : OWN_PRICES;
    if (!groups.has(provider)) {
      const group = el("optgroup");
      group.label = provider;
      groups.set(provider, group);
    }
    const option = el("option", null, model);
    option.value = model;
    groups.get(provider).append(option);
  }
  const first = el("option", null, selected && !models.includes(selected) ? selected : "Choose a model");
  first.value = first.textContent === selected ? selected : "";
  picker.replaceChildren(first, ...[...groups.values()].sort((a, b) => (b.label === OWN_PRICES) - (a.label === OWN_PRICES) || a.label.localeCompare(b.label, "en")));
  picker.value = selected ?? "";
}

// An empty field is undefined, so main can tell it from a 0 or from text that is not a number. A decimal point in a whole
// number field is not one either, as 1.000 can mean a thousand.
function plannerNumber(id) {
  const field = get(id);
  return field.validity.badInput || (field.step === "1" && field.value.includes(".")) ? NaN : field.value === "" ? undefined : Number(field.value);
}

// The session is picked from every account of the tool, so with more than one it may be from another than the person has in mind.
const plannerUsual = ({ days, tool, accounts }) => `your usual ${TOOL_NAMES[tool] ?? tool} session${accounts > 1 ? " across all your accounts" : ""} in the last ${days} days`;

// Marks a result as out of date after a change. A figure stays in place but says so, as taking it away would move the
// field under the person's hands. figure finds it, and button and what name what to press and what it updates.
function plannerOutOfDate(result, figure, button, what) {
  if (!result.querySelector(figure)) return result.replaceChildren(el("p", "note", `Press ${button} to see the cost.`));
  result.children[0].textContent = `Out of date. Press ${button} to update ${what}.`;
  result.classList.add("muted");
}

// Cost estimate

// Set by a change, and settled by main when it compares the numbers for an estimate.
let estimateEdited = false;
// What main made of the usual session, or null, and the line that says so.
let estimateUsual = null;
let estimateFrom = "";
let estimateRuns = 0;
// Whether something changed since the result was worked out.
let estimateStale = false;

function drawEstimate(...lines) {
  estimateStale = false;
  const result = get("estimate-result");
  result.classList.remove("muted");
  result.replaceChildren(...lines);
}

function showEstimateTokens(open) {
  const toggle = get("estimate-tokens-toggle");
  toggle.setAttribute("aria-expanded", String(open));
  toggle.textContent = open ? "Hide token counts" : "Change token counts";
  get("estimate-tokens").hidden = !open;
}

// What the filled in numbers do not show: main agent calls that one price does not fit, what they were recorded to cost
// when the middle figure is not close to it, and the subagents of that session. Every call is priced at the average size,
// so a history that grew across a price tier is one way to be far off. middle is null until there is a figure.
function estimateScope({ model, calls: made, models, recorded: { cost: spent, other, unnamed, unpriced: missing }, subagents, gap }, middle) {
  const lines = [];
  const far = middle !== null && spent !== null && !missing && Math.abs(middle - spent) > spent * 0.05;
  if (other || unnamed || missing || far) {
    const others = models.slice(1);
    lines.push(`The main agent made ${plural(made, "call", "calls")} in that session.`);
    if (other) lines.push(`${count(other)} ran on ${others.length > 1 ? `${others.slice(0, -1).join(", ")} and ` : ""}${others.at(-1)}.`);
    if (unnamed) lines.push(`${plural(unnamed, "names", "name")} no model.`);
    if (missing) lines.push(`${plural(missing, "has", "have")} no known price.`);
    // Part of a cost, or a cost with no figure beside it, cannot be compared, so it is always named.
    if (spent !== null && (missing || !model)) lines.push(`${missing ? "The rest" : `All ${count(made)}`} were recorded at ${money(spent)}${model ? `, and this estimate uses ${model} for all ${count(made)}` : ""}.`);
    else if (model && (other || unnamed)) lines.push(`This estimate uses ${model} for all ${count(made)}.`);
    if (far) lines.push(`Those calls were recorded at ${money(spent)}, which is more than 5% away from the middle figure.`);
    if (far && gap.extras.length) lines.push(`They also paid for ${gap.extras.join(" and ")}, which neither this estimate nor the workload forecast counts.`);
    if (far && gap.followed) lines.push("The workload forecast follows growing history and each model, so it can be closer.");
    if (!model) lines.push("Choose the model to price them on.");
  }
  if (subagents) {
    const { calls, cost, unpriced } = subagents;
    lines.push(`This covers the main agent only. Its subagents made ${plural(calls, "call", "calls")} in that session, ${cost === null ? "with no known price"
      : `which added ${money(cost)}${unpriced ? ` without the ${count(unpriced)} that ${unpriced === 1 ? "has" : "have"} no price` : ""}`}. The workload forecast includes them.`);
  }
  return lines.join(" ");
}

function showEstimateScope(middle) {
  const scope = estimateUsual && !estimateEdited ? estimateScope(estimateUsual, middle) : "";
  text("estimate-agents", scope);
  get("estimate-agents").hidden = !scope;
}

// Fills the card from the usual session each time the page opens, until the person changes a field. The model list
// follows the prices every time, and a result already shown is worked out again.
async function openEstimate() {
  const picker = get("estimate-model");
  const result = get("estimate-result");
  try {
    if (!state) await refresh();
    fillPlannerModels(picker, picker.value);
    if (estimateEdited) {
      if (result.children.length) await runEstimate();
      return;
    }
    const found = await harbor.estimateStart();
    const { days, start } = found;
    estimateUsual = start;
    estimateFrom = `Filled in from ${plannerUsual(found)}. Token counts are its averages per call.`;
    if (estimateEdited) return;
    fillPlannerModels(picker, start?.model);
    showEstimateScope(null);
    for (const [id, value] of [["calls", start?.calls], ["input", start?.input], ["cached", start?.cached], ["cache-write", start?.cacheWrite], ["cache-write-1h", start?.cacheWrite1h],
      ["low", start?.output.low], ["middle", start?.output.middle], ["high", start?.output.high]]) get("estimate-" + id).value = String(value ?? "");
    if (!start) {
      estimateRuns++;
      void checkRun(null);
      drawEstimate();
      text("estimate-from", `These fields start empty. No tool here has 3 sessions with 3 or more calls in the last ${days} days, so there is no usual session to fill them from.`);
      return showEstimateTokens(true);
    }
    text("estimate-from", estimateFrom);
    await runEstimate();
  } catch (error) {
    text("estimate-from", errorText(error));
  }
}
plannerCards.push(openEstimate);

async function runEstimate() {
  const run = ++estimateRuns;
  // An empty field goes as NaN, so main names it instead of reading it as 0.
  const typed = id => plannerNumber("estimate-" + id) ?? NaN;
  const request = { model: get("estimate-model").value, calls: typed("calls"), input: typed("input"), cached: typed("cached"), cacheWrite: typed("cache-write"),
    cacheWrite1h: typed("cache-write-1h"), output: { low: typed("low"), middle: typed("middle"), high: typed("high") } };
  try {
    const found = await harbor.estimateRun(request);
    if (run !== estimateRuns) return;
    // Numbers typed back to the usual session's are the usual session again.
    estimateEdited = !found.usual;
    if (found.usual) text("estimate-from", estimateFrom);
    showEstimateScope(found.middle);
    void checkRun(request);
    if (found.status !== "estimated") {
      return drawEstimate(el("p", null, found.reason), el("p", "note", "You can add a price in Sources and settings."));
    }
    const figures = el("div", "cards");
    for (const [name, key] of [["Low", "low"], ["Middle", "middle"], ["High", "high"]]) {
      const figure = el("div", "well");
      figure.append(el("p", "note", name), el("p", "mid", money(found[key])));
      figures.append(figure);
    }
    const listed = `LiteLLM price list${found.fetchedAt ? ` of ${fullDay.format(localDay(found.fetchedAt))}` : ""}`;
    const notes = el("ul", "notes");
    notes.append(...found.assumptions.map(line => el("li", null, line)));
    // A model the list does not have takes nothing from it, and the notes say where its price is from.
    const prices = found.custom ? `Uses the price you typed for this model.${found.listed ? ` The rest comes from the ${listed}.` : ""}` : found.listed ? `API prices from the ${listed}.` : null;
    drawEstimate(
      el("p", null, `Estimate for ${plural(found.calls, "call", "calls")} to ${found.model}, ${plural(found.inputTokens, "input token", "input tokens")} in all.`),
      figures, ...(prices ? [el("p", "note", prices)] : []), notes);
  } catch (error) {
    if (run !== estimateRuns) return;
    void checkRun(null);
    // The field at fault may be folded away.
    showEstimateTokens(true);
    drawEstimate(el("p", null, errorText(error)));
  }
}

document.getElementById("estimate-form").addEventListener("input", () => {
  estimateEdited = true;
  text("estimate-from", "These are your own numbers, not your usual session's.");
  get("estimate-agents").hidden = true;
  // A reply still on its way is about the old numbers.
  estimateRuns++;
  if (estimateStale) return;
  estimateStale = true;
  plannerOutOfDate(get("estimate-result"), ".cards", "Estimate cost", "these figures");
});
document.getElementById("estimate-form").addEventListener("submit", event => {
  event.preventDefault();
  void runEstimate();
});
document.getElementById("estimate-tokens-toggle").addEventListener("click", () => showEstimateTokens(get("estimate-tokens").hidden));
