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

// An empty field is undefined, so main can tell it from a 0 or from text that is not a number.
function plannerNumber(id) {
  const field = get(id);
  return field.validity.badInput ? NaN : field.value === "" ? undefined : Number(field.value);
}

// Cost estimate

let estimateEdited = false;
let estimateRuns = 0;

function showEstimateTokens(open) {
  const toggle = get("estimate-tokens-toggle");
  toggle.setAttribute("aria-expanded", String(open));
  toggle.textContent = open ? "Hide token counts" : "Change token counts";
  get("estimate-tokens").hidden = !open;
}

// Fills the card from the usual session each time the page opens, until the person changes a field.
async function openEstimate() {
  try {
    if (!state) await refresh();
    const { days, tool, start } = await harbor.estimateStart();
    if (estimateEdited) return;
    fillPlannerModels(get("estimate-model"), start?.model);
    if (!start) {
      text("estimate-from", `These fields start empty. No tool here has 3 sessions with 3 or more calls in the last ${days} days, so there is no usual session to fill them from.`);
      return showEstimateTokens(true);
    }
    text("estimate-from", `Filled in from your usual ${TOOL_NAMES[tool] ?? tool} session in the last ${days} days. Token counts are its averages per call.`);
    for (const [id, value] of [["calls", start.calls], ["input", start.input], ["cached", start.cached], ["cache-write", start.cacheWrite], ["cache-write-1h", start.cacheWrite1h],
      ["low", start.output.low], ["middle", start.output.middle], ["high", start.output.high]]) get("estimate-" + id).value = String(value);
    await runEstimate();
  } catch (error) {
    text("estimate-from", errorText(error));
  }
}
plannerCards.push(openEstimate);

async function runEstimate() {
  const run = ++estimateRuns;
  const result = get("estimate-result");
  const output = { low: plannerNumber("estimate-low"), middle: plannerNumber("estimate-middle"), high: plannerNumber("estimate-high") };
  const request = { model: get("estimate-model").value, calls: plannerNumber("estimate-calls") ?? NaN,
    input: plannerNumber("estimate-input"), cached: plannerNumber("estimate-cached"), cacheWrite: plannerNumber("estimate-cache-write"),
    cacheWrite1h: plannerNumber("estimate-cache-write-1h"), output };
  try {
    const found = await harbor.estimateRun(request);
    if (run !== estimateRuns) return;
    void checkRun(request);
    if (found.status !== "estimated") {
      return result.replaceChildren(el("p", null, found.reason), el("p", "note", "You can add a price in Sources and settings."));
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
    result.replaceChildren(
      el("p", null, `Estimate for ${plural(found.calls, "call", "calls")} to ${found.model}, ${plural(found.inputTokens, "input token", "input tokens")} in all.`),
      figures, el("p", "note", found.custom ? `Uses the price you typed for this model. The rest comes from the ${listed}.` : `API prices from the ${listed}.`), notes);
  } catch (error) {
    if (run !== estimateRuns) return;
    void checkRun(null);
    // The field at fault may be folded away.
    showEstimateTokens(true);
    result.replaceChildren(el("p", null, errorText(error)));
  }
}

document.getElementById("estimate-form").addEventListener("input", () => { estimateEdited = true; });
document.getElementById("estimate-form").addEventListener("submit", event => {
  event.preventDefault();
  void runEstimate();
});
document.getElementById("estimate-tokens-toggle").addEventListener("click", () => showEstimateTokens(get("estimate-tokens").hidden));
