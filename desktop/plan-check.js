"use strict";

// Check before a run. It follows the estimate above it: runEstimate hands over each request it drew, or null when
// there is no estimate, and the old answer goes at once. An edited form has no estimate until it is worked out again.
let checkRequest = null;
let checkPick = null;
let checkRuns = 0;
let checkEdits = 0;

const CHECK_ANSWERS = { fits: "Fits", "may not fit": "May not fit", unknown: "Unknown" };
const checkName = target => target.kind === "relay" ? `${target.client} through the relay`
  : `${TOOL_NAMES[state?.limitSources?.[target.source]] ?? target.source} · ${seatName(target.source, target.seat, true)} · ${target.name} limit`;

async function checkRun(request) {
  checkRequest = request;
  const run = ++checkRuns;
  const result = get("check-result");
  result.replaceChildren();
  if (!request) {
    get("check-form").hidden = true;
    return result.replaceChildren(el("p", "note", "Estimate the cost above to check this run."));
  }
  try {
    const { targets, target, gone, answer, reasons } = await harbor.runCheck(request, checkPick, estimateEdited);
    if (run !== checkRuns) return;
    get("check-form").hidden = !targets.length || (targets.length < 2 && !gone);
    const first = el("option", null, "Choose where it will run");
    first.value = "";
    get("check-target").replaceChildren(first, ...targets.map(item => {
      const option = el("option", null, checkName(item));
      option.value = item.id;
      return option;
    }));
    get("check-target").value = target?.id ?? "";
    const lost = gone ? [el("p", null, "What you picked is no longer there.")] : [];
    if (!targets.length) {
      return result.replaceChildren(...lost, el("p", "note", "Nothing to check against yet. Send an app through the relay in Budgets and give it a daily limit, or use a tool whose plan limits show on Overview."));
    }
    if (!target) return result.replaceChildren(...lost, el("p", "note", "Choose where it will run to see if it fits."));
    const reset = target.resetsAt ? ` It resets ${when(target.resetsAt)}.` : target.kind === "plan" ? " Its reset time is not known." : "";
    result.replaceChildren(el("p", "mid", CHECK_ANSWERS[answer]), el("p", null, `${checkName(target)}.${reset}`), ...reasons.map(reason => el("p", "note", reason)));
  } catch (error) {
    if (run === checkRuns) result.replaceChildren(el("p", null, errorText(error)));
  }
}

// A limit may have changed since the page was last open, and the estimate is worked out again then and hands over its request.
plannerCards.push(() => checkRun(null));

document.getElementById("estimate-form").addEventListener("input", () => {
  checkEdits++;
  void checkRun(null);
});

document.getElementById("check-target").addEventListener("change", () => {
  checkPick = get("check-target").value || null;
  void checkRun(checkRequest);
});
