"use strict";

// What if: the same past calls, with more or less read from the cache or with smaller inputs. Part of the Resource Planner.
const WHAT_IF_FIELDS = ["what-if-share", "what-if-input"];
let whatIfEdited = false;
let whatIfRuns = 0;

// Marks the ready choice that matches what each field holds.
function markWhatIfChoices() {
  for (const id of WHAT_IF_FIELDS) {
    for (const choice of get(id + "-choices").querySelectorAll("button")) {
      choice.setAttribute("aria-pressed", String(!get(id).validity.badInput && choice.dataset.value === get(id).value));
    }
  }
}

// Drops the last answer and any run in flight, so an answer never stands beside fields it was not worked out from.
function clearWhatIf() {
  whatIfRuns++;
  get("what-if-result").replaceChildren();
}

// Works it out each time the page opens, as prices and calls may have changed. It starts on the person's most used model
// until they change something, and then keeps what they set.
async function openWhatIf() {
  try {
    if (!state) await refresh();
    markWhatIfChoices();
    const picker = get("what-if-model");
    fillPlannerModels(picker, whatIfEdited ? picker.value : undefined);
    await runWhatIf();
  } catch (error) {
    text("what-if-share-now", errorText(error));
  }
}
plannerCards.push(openWhatIf);

const whatIfRange = days => days === 1 ? "the last 24 hours" : `the last ${days} days`;

// The real share as the card shows it, in percent with two decimals. Only an exact 0 or 100 reads as one.
const shownShare = share => share === 0 || share === 1 ? share * 100 : Math.min(99.99, Math.max(0.01, Math.round(share * 10000) / 100));

async function runWhatIf() {
  const run = ++whatIfRuns;
  const result = get("what-if-result");
  const picker = get("what-if-model");
  let share = plannerNumber("what-if-share");
  const maxInput = plannerNumber("what-if-input") ?? null;
  try {
    const days = Number(get("what-if-range").value);
    const model = picker.value || null;
    let found = await harbor.whatIf(days, { model, cacheShare: share === undefined ? null : share / 100, maxInput });
    if (run !== whatIfRuns) return;
    // The shown share is rounded, so typing it back means the real one, which is no change.
    const real = share !== undefined && found.cacheShareNow !== null && share === shownShare(found.cacheShareNow);
    if (real) {
      share = undefined;
      found = await harbor.whatIf(days, { model, cacheShare: null, maxInput });
      if (run !== whatIfRuns) return;
    }
    // An empty choice means the most used model, which main names.
    if (!picker.value && found.model) fillPlannerModels(picker, found.model);
    const range = whatIfRange(found.days);
    text("what-if-share-now", found.cacheShareNow == null ? `There is no share to show for ${range}.` : `Your real share in ${range} is ${number.format(shownShare(found.cacheShareNow))}%.`);
    const left = [];
    if (found.snapshots) left.push(plural(found.snapshots, "session total", "session totals"));
    if (found.incomplete) left.push(plural(found.incomplete, "call without full token counts", "calls without full token counts"));
    const leftOut = left.length ? `Left out: ${left.join(" and ")}.` : null;
    if (found.reason) {
      return result.replaceChildren(el("p", null, found.reason), ...(leftOut ? [el("p", "note", leftOut)] : []));
    }
    const changes = [];
    if (share !== undefined) changes.push(`${number.format(share)}% of all input read from the cache`);
    if (maxInput !== null) changes.push(`at most ${plural(maxInput, "input token", "input tokens")} per call`);
    // Two sums of the same prices can differ in the last digits, and that is no difference.
    const same = Math.abs(found.difference) <= found.baseline * 1e-9;
    const [way, direction] = found.difference < 0 ? ["less", "down"] : ["more", "up"];
    const lead = !changes.length ? real ? "That is your real share, so nothing is changed." : "Nothing is changed yet. Pick a value above to see the difference."
      : same ? "That would have cost the same."
      : `That would have cost ${money(Math.abs(found.difference))} ${way}${found.percent === null ? "" : `, ${percent(Math.abs(found.percent) / 100)} ${direction}`}.`;
    const figures = el("div", "cards");
    for (const [name, cost] of [["Without the change", found.baseline], ...(changes.length ? [["With the change", found.changed]] : [])]) {
      const figure = el("div", "well");
      figure.append(el("p", "note", name), el("p", "mid", money(cost)));
      figures.append(figure);
    }
    const listed = `LiteLLM price list${found.fetchedAt ? ` of ${fullDay.format(localDay(found.fetchedAt))}` : ""}`;
    const notes = el("ul", "notes");
    notes.append(...[
      changes.length ? `The change: ${changes.join(" and ")}.` : null,
      `All ${plural(found.calls, "call", "calls")} in ${range} are priced at ${found.model}, whichever model they used.`,
      found.custom ? `Uses the price you typed for this model.${found.listed ? ` The rest comes from the ${listed}.` : ""}`
        : found.listed ? `API prices from the ${listed}.` : "This model has left the price list, so its last published price is used.",
      found.noCachePrice ? "No lower price for cached tokens is known, so they pay the full input price." : null,
      found.cacheLowered ? `This share is below ${maxInput === null ? "your real one" : "the share these calls have after the input limit"}, so the tokens no longer read from the cache pay the full input price.` : null,
      leftOut,
      "Some tools record a missing cache count as zero, so these totals are estimates.",
    ].filter(Boolean).map(line => el("li", null, line)));
    result.replaceChildren(el("p", "mid", lead), figures, notes);
  } catch (error) {
    if (run === whatIfRuns) result.replaceChildren(el("p", null, errorText(error)));
  }
}

document.getElementById("what-if-form").addEventListener("input", () => {
  whatIfEdited = true;
  markWhatIfChoices();
  clearWhatIf();
});
document.getElementById("what-if-form").addEventListener("submit", event => {
  event.preventDefault();
  void runWhatIf();
});
for (const id of WHAT_IF_FIELDS) {
  document.getElementById(id + "-choices").addEventListener("click", async event => {
    const choice = event.target.closest("button");
    if (!choice) return;
    get(id).value = choice.dataset.value;
    whatIfEdited = true;
    markWhatIfChoices();
    // The card keeps its height while it works, so the page does not jump under the pointer.
    const result = get("what-if-result");
    result.style.minHeight = `${result.offsetHeight}px`;
    clearWhatIf();
    await runWhatIf();
    result.style.minHeight = "";
  });
}
