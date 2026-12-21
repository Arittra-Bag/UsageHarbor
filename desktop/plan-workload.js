"use strict";

// Workload forecast, a Resource Planner card. It opens with one figure for a run like the usual session. The token
// counts behind it stay folded away until someone wants to change them.

// The person's own guess: the share of calls that fail, in percent, and the most retries per call. Neither is measured.
const WORKLOAD_RETRIES = { sometimes: [5, 3], often: [20, 3] };
// Every number field of a stage: its key, its label and its smallest value. Shares are typed in percent.
const WORKLOAD_FIELDS = [["calls", "Calls", 1], ["repeats", "Repeats in each run", 1], ["input", "Input of the first call", 0], ["growth", "Input each call adds", 0],
  ["output", "Output per call", 0], ["cacheShare", "Read from the cache, %", 0], ["cacheWriteShare", "Written to the cache, %", 0], ["cacheWrite1hShare", "Written for 1 hour, %", 0]];
const WORKLOAD_SHARES = ["cacheShare", "cacheWriteShare", "cacheWrite1hShare"];

let workloadStages = [];
let workloadIds = 0;
let workloadRuns = 0;
// Whether the stages still are the usual session, and whether the person changed them.
let workloadUsual = false;
let workloadEdited = false;

function showWorkloadDetails(open) {
  const toggle = get("workload-details-toggle");
  toggle.setAttribute("aria-expanded", String(open));
  toggle.textContent = open ? "Hide the details" : "Change the details";
  get("workload-details").hidden = !open;
}

function drawWorkloadStages() {
  workloadStages.forEach(({ title, remove }, i) => {
    title.textContent = `Stage ${i + 1}`;
    remove.setAttribute("aria-label", `Remove stage ${i + 1}`);
    remove.hidden = workloadStages.length === 1;
  });
  get("workload-stages").replaceChildren(...workloadStages.map(stage => stage.box));
}

// One stage's fields, filled from values. A share becomes a percent here and a share again in readWorkloadStage.
function workloadStage(values) {
  const id = `workload-${++workloadIds}`;
  const box = el("div", "well plan-form");
  box.setAttribute("role", "group");
  box.setAttribute("aria-labelledby", id + "-title");
  const head = el("div", "step-head");
  const title = el("h3");
  title.id = id + "-title";
  const remove = el("button", "btn small", "Remove");
  remove.type = "button";
  head.append(title, remove);
  const field = (label, input, key) => {
    input.id = `${id}-${key}`;
    const wrap = el("label", "field", label);
    wrap.append(input);
    return wrap;
  };
  const name = el("input");
  name.value = values.name;
  const model = el("select");
  const modelField = el("label", "field", "Model");
  const select = el("span", "select");
  model.id = id + "-model";
  select.append(model);
  modelField.append(select);
  fillPlannerModels(model, values.model);
  const named = el("div", "row-form");
  named.append(field("Name", name, "name"), modelField);
  const numbers = el("div", "row-form");
  for (const [key, label, min] of WORKLOAD_FIELDS) {
    const input = el("input");
    input.type = "number";
    input.min = String(min);
    const value = values[key];
    input.value = value == null ? "" : String(WORKLOAD_SHARES.includes(key) ? Math.round(value * 1e5) / 1e3 : value);
    numbers.append(field(label, input, key));
  }
  box.append(head, named, numbers);
  const stage = { id, box, title, remove, name, model };
  remove.addEventListener("click", () => {
    const at = workloadStages.indexOf(stage);
    workloadStages.splice(at, 1);
    workloadEdited = true;
    drawWorkloadStages();
    // The button is gone, so focus goes to the stage that took its place, or to the last one.
    workloadStages[Math.min(at, workloadStages.length - 1)].name.focus();
  });
  return stage;
}

function readWorkloadStage({ id, name, model }) {
  const read = { name: name.value, model: model.value };
  for (const [key] of WORKLOAD_FIELDS) {
    const value = plannerNumber(`${id}-${key}`);
    // An empty share is none. The extra digits are cut so shares that add up to 100% still do.
    read[key] = WORKLOAD_SHARES.includes(key) ? Math.round((value ?? 0) * 1e3) / 1e5 : value;
  }
  return read;
}

// Fills the stages from the usual session each time the page opens, until the person changes one.
async function openWorkload() {
  try {
    if (!state) await refresh();
    const { days, tool, stages } = await harbor.workloadStart();
    if (workloadEdited) return;
    workloadUsual = Boolean(stages);
    workloadStages = (stages ?? [{ name: "Main agent", repeats: 1 }]).map(workloadStage);
    drawWorkloadStages();
    if (!stages) {
      text("workload-from", `No tool here has 3 sessions with 3 or more calls in the last ${days} days, so there is no usual session to start from. Fill in a stage below.`);
      return showWorkloadDetails(true);
    }
    text("workload-from", `Based on your usual ${TOOL_NAMES[tool] ?? tool} session in the last ${days} days.`);
    await runWorkload();
  } catch (error) {
    text("workload-from", errorText(error));
  }
}
plannerCards.push(openWorkload);

// Without retries the worst case is the expected cost, so its column is left out.
function workloadTable(stages, retry) {
  const table = el("table", "roles");
  const head = el("tr");
  for (const [i, name] of ["Stage", "Calls", "Expected", ...(retry ? ["Worst case"] : [])].entries()) {
    const th = el("th", i ? "num" : null, name);
    th.scope = "col";
    head.append(th);
  }
  const thead = el("thead");
  thead.append(head);
  const body = el("tbody");
  for (const stage of stages) {
    const row = el("tr");
    const name = el("th", null, stage.name);
    name.scope = "row";
    row.append(name, el("td", "num", count(stage.calls)), el("td", "num", money(stage.expected)));
    if (retry) row.append(el("td", "num", stage.worst === null ? "No limit" : money(stage.worst)));
    body.append(row);
  }
  table.append(thead, body);
  const scroll = el("div", "scroll");
  scroll.append(table);
  return scroll;
}

async function runWorkload() {
  const run = ++workloadRuns;
  const result = get("workload-result");
  const times = plannerNumber("workload-times");
  if (!Number.isSafeInteger(times) || times < 1) return result.replaceChildren(el("p", null, "Type how many times as a whole number, 1 or more."));
  const retry = get("workload-retry").value === "no" ? null
    : { chance: plannerNumber("workload-chance") / 100, cap: plannerNumber("workload-limit") ?? null };
  try {
    const found = await harbor.workloadRun(workloadStages.map(readWorkloadStage).map(stage => ({ ...stage, repeats: stage.repeats * times, retry })));
    if (run !== workloadRuns) return;
    if (found.status !== "estimated") {
      return result.replaceChildren(...found.stages.filter(stage => stage.expected === null).map(stage => el("p", null, `${stage.name}: ${stage.reason}`)),
        el("p", "note", "You can add a price in Sources and settings."));
    }
    const like = workloadUsual && !workloadEdited ? " like your usual session" : " like this";
    const lines = [el("p", null, times === 1 ? `A run${like} costs about` : `${count(times)} runs${like} cost about`), el("p", "big", money(found.expected))];
    if (retry) lines.push(el("p", null, found.worst === null ? found.stages[0].reason : `At worst, if every call needs all its retries: ${money(found.worst)}.`));
    if (found.stages.length > 1) {
      if (found.dominant !== null) lines.push(el("p", null, `${found.dominant} costs the most.`));
      lines.push(workloadTable(found.stages, retry));
    }
    const listed = `LiteLLM price list${found.fetchedAt ? ` of ${fullDay.format(localDay(found.fetchedAt))}` : ""}`;
    const notes = el("ul", "notes");
    notes.append(...found.assumptions.map(line => el("li", null, line)));
    lines.push(el("p", "note", `${plural(found.calls, "call", "calls")} and ${plural(found.inputTokens, "input token", "input tokens")} in all, before retries.`),
      el("p", "note", found.custom ? `Uses a price you typed. The rest comes from the ${listed}.` : `API prices from the ${listed}.`), notes);
    result.replaceChildren(...lines);
  } catch (error) {
    if (run !== workloadRuns) return;
    // The field at fault may be folded away.
    showWorkloadDetails(true);
    result.replaceChildren(el("p", null, errorText(error)));
  }
}

document.getElementById("workload-form").addEventListener("submit", async event => {
  event.preventDefault();
  await runWorkload();
  // The result sits above the form, and may be out of view when the details are open.
  get("workload-result").scrollIntoView({ block: "nearest" });
});
document.getElementById("workload-details").addEventListener("input", () => { workloadEdited = true; });
document.getElementById("workload-details-toggle").addEventListener("click", () => showWorkloadDetails(get("workload-details").hidden));
document.getElementById("workload-retry").addEventListener("change", () => {
  const guess = WORKLOAD_RETRIES[get("workload-retry").value];
  get("workload-retry-guess").hidden = !guess;
  if (guess) [get("workload-chance").value, get("workload-limit").value] = guess.map(String);
});
document.getElementById("workload-add").addEventListener("click", () => {
  // A copy of the last stage, so a new one needs no typing to give an answer.
  const stage = workloadStage({ ...readWorkloadStage(workloadStages.at(-1)), name: `Stage ${workloadStages.length + 1}` });
  workloadStages.push(stage);
  workloadEdited = true;
  drawWorkloadStages();
  stage.name.focus();
});
