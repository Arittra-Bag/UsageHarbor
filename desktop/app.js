"use strict";

const get = id => document.getElementById(id);
const text = (id, value) => { get(id).textContent = value; };
const number = new Intl.NumberFormat();
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" });
const count = value => value == null ? "—" : number.format(value);
const precise = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
function money(value) {
  if (value == null) return "—";
  // Sub-cent costs keep four decimals so they do not round to $0.00.
  if (value > 0 && value < 0.0001) return "<$0.0001";
  return (value > 0 && value < 0.01 ? precise : dollars).format(value);
}
let projectChanged = false;
let refreshing = false;

function showError(id, error) {
  text(id, error.message.replace(/^Error invoking remote method '[^']+': Error: /, ""));
}

async function render() {
  const state = await harbor.state();
  const { totals, official } = state;
  if (state.ledgerIssue) text("status", state.ledgerIssue);
  text("requests", count(totals.requests));
  text("metered", count(totals.metered) + " with usage · Past 7 days");
  text("input", count(totals.input));
  text("cached", "Cached input " + count(totals.cached));
  text("output", count(totals.output));
  text("reasoning", "Reasoning " + count(totals.reasoning));
  text("estimate", money(totals.cost));
  text("estimate-note", totals.unpriced ? `Unpriced calls: ${count(totals.unpriced)} · Settings` : "From your model prices · Past 7 days");
  text("spend", official ? dollars.format(official.costs.reduce((sum, day) => sum + day.micros, 0) / 1000000) : "—");
  text("source", official ? (official.project ? "Project" : "Organization") + " · " + stamp.format(new Date(official.checkedAt)) : "Optional organization report");
  text("official-usage", official ? `${count(official.usage.requests)} reported requests · ${count(official.usage.input)} input · ${count(official.usage.output)} output` : "");
  get("endpoint").value = state.endpoint;
  if (!projectChanged) get("project-id").value = official?.project || "";
  text("vault", state.vaultAvailable ? "Keys are encrypted by your operating system." : "Unlock an operating system credential store to save keys.");
  for (const slot of ["project", "admin"]) {
    get(slot + "-key").disabled = !state.vaultAvailable;
    get(slot + "-key").placeholder = state.credentials[slot] ? "Saved · paste to replace" : "Paste API key";
  }
  get("calls").replaceChildren(...state.calls.map(row => {
    const item = document.createElement("tr");
    for (const value of [stamp.format(new Date(row.at)), row.client || "—",
      row.model || row.endpoint, row.status, count(row.input), count(row.output), money(row.cost), number.format(row.milliseconds) + " ms"]) {
      const cell = document.createElement("td");
      cell.textContent = value;
      item.append(cell);
    }
    return item;
  }));
  if (!state.calls.length) {
    const row = get("calls").insertRow();
    const cell = row.insertCell();
    cell.colSpan = 8;
    cell.textContent = "Create a client token and configure a client to see usage here.";
  }
  // Redrawing would discard a cap the user is typing, so skip it while focus is in the list.
  if (!get("clients").contains(document.activeElement)) get("clients").replaceChildren(...state.clients.map(client => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.textContent = "Revoke";
    button.setAttribute("aria-label", "Revoke " + client.name);
    button.addEventListener("click", async () => {
      try {
        await harbor.removeClient(client.id);
        if (get("new-token").dataset.name === client.name) hideToken();
        await render();
      } catch (error) { showError("status", error); }
    });
    const name = document.createElement("strong");
    name.textContent = client.name;
    const usage = document.createElement("span");
    usage.className = "client-usage";
    usage.textContent = `${count(client.requests)} requests · ${money(client.cost)} · 7 days`;
    item.append(name, usage, capForm(client, state.budgets[client.name]), button);
    return item;
  }));
  if (!get("settings").open) renderPrices(state.prices);
  renderInsights(state.insights);
  return state;
}

const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });

function renderParetoList(id, rows, empty) {
  get(id).replaceChildren(...rows.map(row => {
    const item = document.createElement("li");
    if (row.vital) item.className = "vital";
    const head = document.createElement("span");
    head.className = "head";
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = row.name;
    name.title = row.name;
    head.append(name);
    if (row.vital) {
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = "Top 80%";
      head.append(tag);
    }
    const value = document.createElement("span");
    value.className = "value";
    value.textContent = `${money(row.cost)} · ${percent.format(row.share)}`;
    const bar = document.createElement("span");
    bar.className = "bar";
    bar.setAttribute("aria-hidden", "true");
    const fill = document.createElement("i");
    fill.style.width = (row.share * 100).toFixed(1) + "%";
    bar.append(fill);
    item.append(head, value, bar);
    return item;
  }));
  if (!rows.length) {
    const item = document.createElement("li");
    item.textContent = empty;
    get(id).append(item);
  }
}

function renderInsights(insights) {
  renderParetoList("pareto-models", insights.models, "No priced calls yet.");
  renderParetoList("pareto-clients", insights.clients, "No priced calls yet.");
  text("cache-rate", insights.cache.rate == null ? "—" : percent.format(insights.cache.rate));
  text("cache-note", insights.cache.saved ? `Saved ${money(insights.cache.saved)} against full input prices` : "Share of input tokens served from cache");
  const whatIf = insights.whatIf;
  const alternatives = whatIf?.alternatives ?? [];
  text("whatif-note", alternatives.length ? `${whatIf.model} cost ${money(whatIf.cost)}. The same tokens would cost:` : "Add prices for two or more models to compare.");
  get("whatif").replaceChildren(...alternatives.map(row => {
    const item = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = row.model;
    const value = document.createElement("span");
    value.textContent = money(row.cost);
    if (row.change != null) value.textContent += ` (${row.change > 0 ? "+" : ""}${percent.format(row.change)})`;
    if (row.change < 0) value.className = "down";
    item.append(name, value);
    return item;
  }));
  const forecast = insights.forecast;
  text("forecast", forecast ? money(forecast.expected) : "—");
  if (forecast) {
    text("forecast-note", `Estimated range ${money(forecast.low)} to ${money(forecast.high)}`);
  } else if (insights.forecastUnpriced) {
    text("forecast-note", `Forecast paused · ${count(insights.forecastUnpriced)} calls with missing prices or token counts.`);
  } else {
    text("forecast-note", `Needs ${insights.forecastDays} days of history from the first priced call. Day ${insights.historyDays} of ${insights.forecastDays}.`);
  }
}

function renderPrices(prices) {
  get("prices").replaceChildren(...prices.map(price => {
    const row = document.createElement("tr");
    const form = "price-" + price.model;
    const name = document.createElement("td");
    name.textContent = price.model;
    row.append(name);
    for (const field of ["input", "cached", "output"]) {
      const cell = document.createElement("td");
      const input = document.createElement("input");
      Object.assign(input, { type: "number", min: "0", max: "10000", step: "any", name: field, value: price[field] ?? "" });
      input.setAttribute("form", form);
      input.setAttribute("aria-label", `${price.model} ${field === "cached" ? "cached input" : field} price`);
      cell.append(input);
      row.append(cell);
    }
    const save = document.createElement("td");
    const formElement = document.createElement("form");
    formElement.id = form;
    const button = document.createElement("button");
    button.textContent = "Save";
    button.setAttribute("aria-label", "Save " + price.model + " prices");
    formElement.append(button);
    formElement.addEventListener("submit", async event => {
      event.preventDefault();
      const value = field => { const raw = formElement.elements[field].value; return raw === "" ? null : Number(raw); };
      try {
        await harbor.savePrice(price.model, value("input"), value("cached"), value("output"));
        text("prices-status", "Saved " + price.model + ".");
        await render();
      } catch (error) { showError("prices-status", error); }
    });
    save.append(formElement);
    row.append(save);
    return row;
  }));
  if (!prices.length) {
    const cell = get("prices").insertRow().insertCell();
    cell.colSpan = 5;
    cell.textContent = "Models appear here after their first call with usage.";
  }
}

// A daily cap per client token. The relay refuses billable calls once priced spend over 24 hours reaches it.
function capForm(client, budget) {
  const form = document.createElement("form");
  form.className = "cap";
  const label = document.createElement("label");
  const id = "cap-" + client.id;
  label.htmlFor = id;
  label.textContent = "Daily cap";
  const input = document.createElement("input");
  Object.assign(input, { id, type: "number", min: "0.01", max: "100000", step: "0.01", placeholder: "No cap", value: budget?.cap ?? "" });
  input.setAttribute("aria-describedby", id + "-status");
  const save = document.createElement("button");
  save.textContent = "Save";
  save.setAttribute("aria-label", "Save daily cap for " + client.name);
  const status = document.createElement("span");
  status.id = id + "-status";
  status.className = "cap-status";
  if (budget) {
    status.textContent = `${money(budget.spent)} of ${money(budget.cap)} · 24 h` + (budget.unpriced ? ` · ${count(budget.unpriced)} unpriced not counted` : "");
    if (budget.spent >= budget.cap) {
      const stopped = document.createElement("span");
      stopped.className = "stopped";
      stopped.textContent = "Stopped";
      status.prepend(stopped);
    }
  }
  form.append(label, input, save, status);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    try {
      await harbor.setCap(client.id, input.value === "" ? null : Number(input.value));
      text("status", input.value === "" ? `Removed the cap for ${client.name}.` : `Saved the daily cap for ${client.name}.`);
      // Release focus so render() redraws the list with the new cap.
      document.activeElement.blur();
      await render();
      get(id)?.focus();
    } catch (error) { showError("status", error); }
  });
  return form;
}

function hideToken() {
  get("token").value = "";
  get("new-token").hidden = true;
  delete get("new-token").dataset.name;
}

function copy(id) {
  const input = get(id);
  input.focus();
  input.select();
  if (document.execCommand("copy")) text("status", "Copied.");
}

get("copy-endpoint").addEventListener("click", () => copy("endpoint"));
get("copy-token").addEventListener("click", () => copy("token"));
get("hide-token").addEventListener("click", hideToken);
get("settings-open").addEventListener("click", async () => {
  try { renderPrices((await harbor.state()).prices); } catch (error) { showError("status", error); }
  get("settings").showModal();
});
get("done").addEventListener("click", () => get("settings").close());
get("settings").addEventListener("close", () => {
  for (const slot of ["project", "admin"]) get(slot + "-key").value = "";
});
get("project-id").addEventListener("input", () => { projectChanged = true; });

get("client-form").addEventListener("submit", async event => {
  event.preventDefault();
  try {
    const { name, token } = await harbor.addClient(get("name").value);
    get("name").value = "";
    get("token").value = token;
    get("new-token").hidden = false;
    get("new-token").dataset.name = name;
    get("token").focus();
    await render();
  } catch (error) { showError("status", error); }
});

for (const slot of ["project", "admin"]) {
  get(slot + "-form").addEventListener("submit", async event => {
    event.preventDefault();
    const field = get(slot + "-key");
    const key = field.value;
    field.value = "";
    try {
      await harbor.saveKey(slot, key);
      text(slot + "-status", "Saved.");
      await render();
    } catch (error) { showError(slot + "-status", error); }
  });
}

get("refresh").addEventListener("click", async () => {
  if (refreshing) return;
  refreshing = true;
  get("refresh").disabled = true;
  text("status", "Refreshing…");
  try {
    if ((await render()).credentials.admin) {
      await harbor.readReport(get("project-id").value.trim());
      projectChanged = false;
      await render();
      text("status", "Local usage and OpenAI reporting refreshed.");
    } else {
      text("status", "Local usage refreshed.");
    }
  } catch (error) { showError("status", error); }
  finally {
    refreshing = false;
    get("refresh").disabled = false;
  }
});

harbor.onChange(() => render().catch(error => showError("status", error)));
render().catch(error => showError("status", error));
