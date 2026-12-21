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
// What main made of the usual session, or null, and whether the person changed the stages since.
let workloadUsual = null;
let workloadEdited = false;
// Whether something changed since the result was worked out.
let workloadStale = false;

function showWorkloadDetails(open) {
  const toggle = get("workload-details-toggle");
  toggle.setAttribute("aria-expanded", String(open));
  toggle.textContent = open ? "Hide the details" : "Change the details";
  get("workload-details").hidden = !open;
}

function drawWorkload(...lines) {
  workloadStale = false;
  const result = get("workload-result");
  result.classList.remove("muted");
  result.replaceChildren(...lines);
}

// Anything typed or chosen makes the result out of date, and a reply still on its way too. A figure stays in place but
// says so, as taking it away would move the field under the person's hands.
function workloadChanged() {
  workloadRuns++;
  if (workloadStale) return;
  workloadStale = true;
  const result = get("workload-result");
  if (!result.querySelector(".big")) return result.replaceChildren(el("p", "note", "Press Forecast cost to see the cost."));
  result.children[0].textContent = "Out of date. Press Forecast cost to update this figure.";
  result.classList.add("muted");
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
  // A name that ends in the model keeps up with a new choice, so the table never names a model that is not used.
  // Main names a stage without one "model unknown".
  let named = values.model || "model unknown";
  model.addEventListener("change", () => {
    const next = model.value || "model unknown";
    if (name.value.endsWith(`, ${named}`)) name.value = name.value.slice(0, -named.length) + next;
    named = next;
  });
  const first = el("div", "row-form");
  first.append(field("Name", name, "name"), modelField);
  const numbers = el("div", "row-form");
  for (const [key, label, min] of WORKLOAD_FIELDS) {
    const input = el("input");
    input.type = "number";
    input.min = String(min);
    const value = values[key];
    input.value = value == null ? "" : String(WORKLOAD_SHARES.includes(key) ? Math.round(value * 1e5) / 1e3 : value);
    numbers.append(field(label, input, key));
  }
  box.append(head, first, numbers);
  const stage = { id, box, title, remove, name, model };
  remove.addEventListener("click", () => {
    const at = workloadStages.indexOf(stage);
    workloadStages.splice(at, 1);
    workloadEdited = true;
    workloadChanged();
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

function workloadFrom({ days, tool, start }) {
  if (!start) return `No tool here has 3 sessions with 3 or more calls in the last ${days} days, so there is no usual session to start from. Fill in a stage below.`;
  const based = `Based on your usual ${TOOL_NAMES[tool] ?? tool} session in the last ${days} days.`;
  if (!start.left) return based;
  const { calls, cost, unpriced } = start.left;
  const others = `${based} Only its costliest parts are here. ${plural(calls, "other call", "other calls")} in it`;
  if (cost === null) return `${others} ${calls === 1 ? "has" : "have"} no known price.`;
  return `${others} cost ${money(cost)}${unpriced ? `, without the ${count(unpriced)} that ${unpriced === 1 ? "has" : "have"} no price` : ""}.`;
}

// Fills the stages from the usual session each time the page opens, until the person changes one. The model lists follow
// the prices every time, and a result that is up to date is worked out again.
async function openWorkload() {
  try {
    if (!state) await refresh();
    for (const { model } of workloadStages) fillPlannerModels(model, model.value);
    if (workloadEdited) {
      if (!workloadStale) await runWorkload();
      return;
    }
    const found = await harbor.workloadStart();
    // Typed while main was working.
    if (workloadEdited) return;
    workloadUsual = found.start;
    workloadStages = (found.start?.stages ?? [{ name: "Main agent", repeats: 1 }]).map(workloadStage);
    drawWorkloadStages();
    text("workload-from", workloadFrom(found));
    if (found.start) return await runWorkload();
    workloadRuns++;
    drawWorkload();
    showWorkloadDetails(true);
  } catch (error) {
    // The person's own stages do not need the usual session.
    if (workloadEdited) return;
    workloadRuns++;
    drawWorkload();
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

// Next to the figure while it still is for the usual session: what that session paid for beyond it, and what it really cost
// when the two are far apart.
function workloadCaveats({ extras, session }) {
  const lines = [];
  if (extras.length) lines.push(`Your usual session also paid for ${extras.join(" and ")}, which this leaves out.`);
  if (session) lines.push(`Your usual session really cost ${money(session.cost)}. This forecast makes it ${money(session.forecast)}, so take it as a rough guide.`);
  return lines.map(line => el("p", null, line));
}

async function runWorkload() {
  const run = ++workloadRuns;
  const times = plannerNumber("workload-times");
  if (!Number.isSafeInteger(times) || times < 1) return drawWorkload(el("p", null, "Type how many times as a whole number, 1 or more."));
  const retry = get("workload-retry").value === "no" ? null
    : { chance: plannerNumber("workload-chance") / 100, cap: plannerNumber("workload-limit") ?? null };
  try {
    const found = await harbor.workloadRun({ times, stages: workloadStages.map(stage => ({ ...readWorkloadStage(stage), retry })) });
    if (run !== workloadRuns) return;
    if (found.status !== "estimated") {
      return drawWorkload(...found.stages.filter(stage => stage.expected === null).map(stage => el("p", null, `${stage.name}: ${stage.reason}`)),
        el("p", "note", "You can add a price in Sources and settings."));
    }
    const usual = workloadUsual && !workloadEdited;
    const like = usual ? " like your usual session" : " like this";
    const lines = [el("p", null, times === 1 ? `A run${like} costs about` : `${count(times)} runs${like} cost about`), el("p", "big", money(found.expected))];
    if (usual) lines.push(...workloadCaveats(workloadUsual));
    if (retry) lines.push(el("p", null, found.worst === null ? found.stages[0].reason : `At worst, if every call needs all its retries: ${money(found.worst)}.`));
    if (found.stages.length > 1) {
      if (found.dominant !== null) lines.push(el("p", null, `${found.dominant} costs the most.`));
      else if (found.expected > 0) lines.push(el("p", null, "The costliest stages cost about the same."));
      lines.push(workloadTable(found.stages, retry));
    }
    const listed = `LiteLLM price list${found.fetchedAt ? ` of ${fullDay.format(localDay(found.fetchedAt))}` : ""}`;
    const notes = el("ul", "notes");
    notes.append(...found.assumptions.map(line => el("li", null, line)));
    lines.push(el("p", "note", `${plural(found.calls, "call", "calls")} and ${plural(found.inputTokens, "input token", "input tokens")} in all, before retries.`),
      el("p", "note", found.custom ? `Uses a price you typed. The rest comes from the ${listed}.` : `API prices from the ${listed}.`), notes);
    drawWorkload(...lines);
  } catch (error) {
    if (run !== workloadRuns) return;
    // The field at fault may be folded away.
    showWorkloadDetails(true);
    drawWorkload(el("p", null, errorText(error)));
  }
}

document.getElementById("workload-form").addEventListener("submit", async event => {
  event.preventDefault();
  await runWorkload();
  // The result sits above the form, and may be out of view when the details are open.
  get("workload-result").scrollIntoView({ block: "nearest" });
});
document.getElementById("workload-details").addEventListener("input", () => { workloadEdited = true; });
document.getElementById("workload-form").addEventListener("input", workloadChanged);
document.getElementById("workload-details-toggle").addEventListener("click", () => showWorkloadDetails(get("workload-details").hidden));
document.getElementById("workload-retry").addEventListener("change", () => {
  const guess = WORKLOAD_RETRIES[get("workload-retry").value];
  get("workload-retry-guess").hidden = !guess;
  if (guess) [get("workload-chance").value, get("workload-limit").value] = guess.map(String);
});
document.getElementById("workload-add").addEventListener("click", () => {
  // A copy of the last stage, so a new one needs no typing to give an answer. There is none until the usual session is read.
  const last = workloadStages.at(-1);
  if (!last) text("workload-from", "These are your own numbers, not your usual session's.");
  const stage = workloadStage({ ...(last ? readWorkloadStage(last) : { repeats: 1 }), name: `Stage ${workloadStages.length + 1}` });
  workloadStages.push(stage);
  workloadEdited = true;
  workloadChanged();
  drawWorkloadStages();
  stage.name.focus();
});
