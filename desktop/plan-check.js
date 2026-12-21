"use strict";

// Check before a run. It follows the estimate above it: runEstimate hands over each request it drew, or null when
// there is no estimate, and the old answer goes at once. An edited form has no estimate until it is worked out again.
let checkRequest = null;
let checkPick = null;
let checkRuns = 0;
// The id of the target whose answer shows, or null.
let checkShown = null;

const CHECK_ANSWERS = { fits: "Fits", "may not fit": "May not fit", unknown: "Unknown" };
const checkName = target => target.kind === "relay" ? `${target.client} through the relay`
  : `${TOOL_NAMES[state?.limitSources?.[target.source]] ?? target.source} · ${seatName(target.source, target.seat, true)} · ${target.name} limit`;

// Draws only what differs, so a screen reader hears nothing when a second look gives the same answer. lines are [class, text].
function drawCheck(...lines) {
  const result = get("check-result");
  if (result.children.length !== lines.length) return result.replaceChildren(...lines.map(([cls, words]) => el("p", cls, words)));
  lines.forEach(([cls, words], i) => {
    const line = result.children[i];
    if (line.textContent === words) return;
    line.className = cls ?? "";
    line.textContent = words;
  });
}

function drawCheckTargets(targets, picked) {
  const picker = get("check-target");
  const options = [["", "Choose where it will run"], ...targets.map(target => [target.id, checkName(target)])];
  const same = picker.children.length === options.length && options.every(([id, name], i) => picker.children[i].value === id && picker.children[i].textContent === name);
  if (!same) {
    picker.replaceChildren(...options.map(([id, name]) => {
      const option = el("option", null, name);
      option.value = id;
      return option;
    }));
  }
  if (!same || picker.value !== picked) picker.value = picked;
}

function checkRun(request) {
  checkRequest = request;
  checkRuns++;
  checkShown = null;
  get("check-result").replaceChildren();
  if (request) return askCheck();
  get("check-form").hidden = true;
  drawCheck(["note", "Estimate the cost above to check this run."]);
}

// app.js calls this when new data arrives, as spend, limits or a relay pause can change the answer. The estimate stays, and
// so does the target, as a second app may have turned up.
function recheckRun() {
  if (checkShown && !get("view-planner").hidden) return askCheck(checkShown);
}

async function askCheck(pick = checkPick) {
  const run = ++checkRuns;
  try {
    const { targets, target, gone, answer, reasons } = await harbor.runCheck(checkRequest, pick);
    if (run !== checkRuns) return;
    get("check-form").hidden = !targets.length || (targets.length < 2 && !gone);
    drawCheckTargets(targets, target?.id ?? "");
    checkShown = target?.id ?? null;
    // The list now shows it as chosen, so the next estimate keeps it too.
    if (target && targets.length > 1) checkPick = target.id;
    const lost = gone && checkPick ? [[null, "What you picked is no longer there."]] : [];
    if (!targets.length) {
      return drawCheck(...lost, ["note", "Nothing to check against yet. Send an app through the relay in Budgets and give it a daily limit, or use a tool whose plan limits show on Overview."]);
    }
    if (!target) return drawCheck(...lost, ["note", "Choose where it will run to see if it fits."]);
    const reset = target.resetsAt ? ` It resets ${when(target.resetsAt)}.` : target.kind === "plan" ? " Its reset time is not known." : "";
    drawCheck(["mid", CHECK_ANSWERS[answer]], [null, `${checkName(target)}.${reset}`], ...reasons.map(reason => ["note", reason]));
  } catch (error) {
    if (run === checkRuns) drawCheck([null, errorText(error)]);
  }
}

// A limit may have changed since the page was last open, and the estimate is worked out again then and hands over its request.
plannerCards.push(() => checkRun(null));

document.getElementById("estimate-form").addEventListener("input", () => { void checkRun(null); });

document.getElementById("check-target").addEventListener("change", () => {
  checkPick = get("check-target").value || null;
  void checkRun(checkRequest);
});
