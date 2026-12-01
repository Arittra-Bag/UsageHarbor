"use strict";

const get = id => document.getElementById(id);
const text = (id, value) => { get(id).textContent = value; };
const number = new Intl.NumberFormat();
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const precise = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const compactFormat = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const percentFormat = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 0 });
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const dayMonth = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long" });
const shortDay = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const dayShort = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const weekdayDate = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const clockSeconds = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });
const started = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const weekdayShort = new Intl.DateTimeFormat(undefined, { weekday: "short" });

const count = value => value == null ? "0" : number.format(value);
const compact = value => compactFormat.format(value || 0);
const percent = value => value > 0 && value < 0.01 ? "<1%" : percentFormat.format(value || 0);
function money(value) {
  if (value == null) return "$0.00";
  // Sub-cent costs keep four decimals so they do not round to $0.00.
  if (value > 0 && value < 0.0001) return "<$0.0001";
  return (value > 0 && value < 0.01 ? precise : dollars).format(value);
}
const plural = (n, one, many) => `${count(n)} ${n === 1 ? one : many}`;
const errorText = error => String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': Error: /, "");
const localDay = day => { const [y, m, d] = day.split("-").map(Number); return new Date(y, m - 1, d); };
const hourLabel = hour => clock.format(new Date(2026, 0, 5, hour));

function ago(iso) {
  if (!iso) return "not yet";
  const seconds = Math.round((new Date(iso) - Date.now()) / 1000);
  const steps = [[60, "second"], [3600, "minute", 60], [86400, "hour", 3600], [Infinity, "day", 86400]];
  for (const [limit, unit, size = 1] of steps) {
    if (Math.abs(seconds) < limit) return relative.format(Math.round(seconds / size), unit);
  }
}

function duration(ms) {
  const minutes = Math.round(Math.max(0, ms) / 60000);
  if (minutes < 1) return "under a minute";
  // Codex threads can be resumed for weeks, so long spans read in days.
  if (minutes >= 48 * 60) return `over ${Math.floor(minutes / 1440)} days`;
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
}

// Day buckets arrive as YYYY-MM-DD and hour buckets as HH:MM, both in local time.
function bucketLabel(bucket) {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(bucket.label ?? "");
  return day ? shortDay.format(new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]))) : bucket.label ?? "";
}

function el(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content != null) node.textContent = content;
  return node;
}

const TOOL_IDS = ["claude-code", "codex", "opencode", "relay"];
const TOOL_NAMES = { "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", relay: "API via relay" };
const toolId = name => Object.keys(TOOL_NAMES).find(id => TOOL_NAMES[id] === name) ?? "relay";
const swatch = id => { const s = el("span", "swatch t-" + id); s.setAttribute("aria-hidden", "true"); return s; };

let state;
let range = 30;
let tool = "";
let shown = 50;
let projectEdited = false;
const pendingPrices = new Set();

function say(message, isError = false) {
  const status = get("status");
  status.textContent = message;
  status.classList.toggle("error", isError);
}

// Runs a window API call with the button disabled and reports the outcome in plain words.
async function act(button, fn, done) {
  if (button) button.disabled = true;
  try {
    await fn();
    if (done) say(done);
  } catch (error) {
    say(errorText(error), true);
  } finally {
    if (button) button.disabled = false;
  }
  await refresh();
}

let latest = 0;
async function refresh() {
  const ticket = ++latest;
  try {
    const next = await harbor.state(range);
    if (ticket !== latest) return;
    state = next;
    render();
  } catch (error) {
    if (!state) get("shell").hidden = false;
    say(errorText(error), true);
  }
}

function render() {
  const firstRun = !!state.firstRun;
  get("shell").hidden = firstRun;
  get("onboarding").hidden = !firstRun;
  if (firstRun) return renderOnboarding();
  get("issue").hidden = !state.issue;
  text("issue", state.issue || "");
  renderStatus();
  renderOverview();
  renderActivity();
  renderBudgets();
  renderSettings();
}

// Navigation

const VIEWS = ["overview", "activity", "budgets", "settings"];
function route(moveFocus) {
  const view = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "overview";
  for (const name of VIEWS) get("view-" + name).hidden = name !== view;
  for (const link of document.querySelectorAll(".links a")) {
    if (link.dataset.view === view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (moveFocus) {
    const heading = get("view-" + view).querySelector("h1");
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

function renderStatus() {
  const enabled = state.settings?.sources ?? {};
  const watching = (state.sources ?? []).filter(s => s.found && enabled[s.id] !== false).length;
  const reading = (state.sources ?? []).some(s => s.reading);
  text("watching", reading ? "Reading your logs" : watching ? `Watching ${plural(watching, "source", "sources")}` : "No sources found yet");
  get("watch-dot").className = "dot" + (watching ? "" : " off");
  text("updated", state.updatedAt ? `Updated ${ago(state.updatedAt)}` : "");
  const relay = state.relay ?? {};
  text("relay-line", relay.error ? "Relay could not start" : state.settings?.relayPaused ? "Relay paused"
    : relay.running ? `Relay on 127.0.0.1:${relay.port}` : "Relay off");
}

// Overview

function renderOverview() {
  const { totals = {}, insights = {} } = state;
  text("today", weekdayDate.format(new Date()));
  for (const button of document.querySelectorAll("[data-range]")) button.setAttribute("aria-pressed", String(Number(button.dataset.range) === range));
  const sources = state.sources ?? [];
  get("no-sources").hidden = sources.some(s => s.found || s.reading);

  const span = range === 1 ? "Today" : `Last ${range} days`;
  text("cost-title", `${span} at API prices`);
  text("cost", money(totals.cost));
  const note = get("cost-note");
  note.replaceChildren();
  if (totals.previousCost > 0) {
    const change = totals.cost / totals.previousCost - 1;
    const before = range === 1 ? "yesterday" : `the ${range} days before`;
    if (Math.abs(change) < 0.005) note.append(`About the same as ${before} · `);
    else note.append(el("b", change > 0 ? "more" : "less", `${percent(Math.abs(change))} ${change > 0 ? "more" : "less"}`), ` than ${before} · `);
  }
  note.append(plural(totals.calls ?? 0, "model call", "model calls"));
  get("unpriced-note").hidden = !totals.unpriced;
  text("unpriced-text", `${plural(totals.unpriced, "call has", "calls have")} no price yet, so the total leaves them out.`);

  const plans = state.plans ?? {};
  const paid = ["anthropic", "openai"].filter(p => plans[p]?.monthly > 0);
  get("plan-empty").hidden = paid.length > 0;
  get("plan-note").hidden = !paid.length;
  if (paid.length) {
    const monthly = paid.reduce((sum, p) => sum + plans[p].monthly, 0);
    const value = paid.reduce((sum, p) => sum + (plans[p].value ?? 0), 0);
    text("plan-ratio", `${(value / monthly).toFixed(1)}×`);
    const tools = paid.map(p => p === "anthropic" ? "Claude Code" : "Codex").join(" and ");
    text("plan-note", `Your plans cost ${money(monthly)} a month. ${tools} used ${money(value)} at API prices in the last 30 days.`);
  } else text("plan-ratio", "");

  const forecast = insights.forecast;
  const weeks = Math.round((insights.forecastDays ?? 56) / 7);
  text("forecast", forecast ? money(forecast.expected) : "Not yet");
  text("forecast-note", forecast
    ? `Likely between ${money(forecast.low)} and ${money(forecast.high)}, from your last ${weeks} weeks.${insights.forecastUnpriced ? " Calls without a price are left out." : ""}`
    : `A forecast needs ${weeks} weeks of history. You have ${plural(insights.historyDays ?? 0, "day", "days")} so far.`);

  renderLimits();
  renderChart();
  renderModels();
  renderProjects();
  renderInsights();
}

function meter(id, fillId, value, label) {
  const bar = get(id);
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  bar.setAttribute("aria-valuenow", String(clamped));
  bar.setAttribute("aria-valuetext", label);
  get(fillId).style.width = clamped + "%";
}

function renderLimits() {
  const { codex, claude } = state.limits ?? {};
  const now = Date.now();
  get("limits").hidden = !codex && !claude;
  get("limit-codex").hidden = !codex;
  if (codex) {
    const minutes = codex.windowMinutes ?? 10080;
    text("codex-label", `Codex ${minutes === 10080 ? "weekly" : minutes % 60 ? `${minutes} minute` : `${minutes / 60} hour`} limit`);
    const resets = codex.resetsAt ? Date.parse(codex.resetsAt) : null;
    const used = codex.usedPercent ?? 0;
    const tone = used >= 90 ? "clay" : used >= 75 ? "amber" : "";
    get("codex-used").className = tone ? "c-" + tone : "";
    get("codex-fill").className = tone ? "fill-" + tone : "";
    if (resets && resets < now) {
      text("codex-used", "Reset");
      meter("codex-meter", "codex-fill", 0, "Reset since Codex last wrote its log");
      text("codex-note", `The window reset on ${weekdayDate.format(resets)}. Fresh numbers arrive with your next Codex session.`);
    } else {
      text("codex-used", `${Math.round(used)}% used`);
      meter("codex-meter", "codex-fill", used, `${Math.round(used)}% used`);
      let line = resets ? `Resets ${weekdayDate.format(resets)} at ${clock.format(resets)}.` : "";
      const startAt = resets ? resets - minutes * 60000 : null;
      if (startAt && used > 0 && used < 100 && now > startAt) {
        const full = startAt + (now - startAt) * (100 / used);
        line += full < resets ? ` At this pace you reach 100% on ${weekdayDate.format(full)} around ${clock.format(full)}.` : " At this pace you stay under the limit.";
      }
      text("codex-note", line.trim());
    }
  }
  get("limit-claude").hidden = !claude;
  if (claude) {
    const start = new Date(claude.start), end = new Date(claude.end);
    text("claude-cost", `${money(claude.cost)} so far`);
    const elapsed = (now - start) / (end - start) * 100;
    meter("claude-meter", "claude-fill", elapsed, `${Math.round(Math.min(100, Math.max(0, elapsed)))}% of the window has passed`);
    text("claude-note", `Window started ${clock.format(start)} and ends ${clock.format(end)}. ${plural(claude.calls ?? 0, "call", "calls")} so far. Estimated from activity.`);
  }
}

function renderChart() {
  const buckets = state.series?.buckets ?? [];
  const hourly = state.series?.unit === "hour";
  const totals = Object.fromEntries((state.tools ?? []).map(t => [t.id, t]));
  get("legend").replaceChildren(...TOOL_IDS.filter(id => totals[id]?.cost > 0 || totals[id]?.calls > 0).map(id => {
    const item = el("li");
    item.append(swatch(id), TOOL_NAMES[id], el("b", null, money(totals[id].cost)));
    return item;
  }));
  text("daily-title", hourly ? "Today, hour by hour" : "Every day, by tool");
  const max = Math.max(0, ...buckets.map(b => b.total || 0));
  const empty = !max;
  get("chart").hidden = empty;
  get("axis").hidden = empty;
  get("chart-empty").hidden = !empty;
  if (empty) return;

  const height = 184;
  const px = value => value > 0 ? Math.max(2, Math.round(value / max * height)) + "px" : null;
  const dense = buckets.length > 31;
  get("bars").classList.toggle("dense", dense);
  get("axis").classList.toggle("dense", dense);
  get("bars").replaceChildren(...buckets.map(bucket => {
    const bar = el("div", "bar");
    bar.title = `${bucketLabel(bucket)}: ${money(bucket.total)}`;
    for (const id of TOOL_IDS) {
      const h = px(bucket.bySource?.[id]);
      if (!h) continue;
      const piece = el("i", "t-" + id);
      piece.style.height = h;
      bar.append(piece);
    }
    return bar;
  }));
  const step = buckets.length <= 7 ? 1 : buckets.length <= 24 ? 6 : buckets.length <= 31 ? 7 : 14;
  // A label too close to the right end would hang past the chart, so the last one is skipped there.
  get("axis").replaceChildren(...buckets.map((b, i) => el("span", null, i % step || buckets.length - i <= step * 0.6 ? "" : bucketLabel(b))));

  // Hour buckets compare against the average hour of the last 7 full days.
  const calendar = state.calendar ?? [];
  const average = hourly
    ? calendar.slice(-8, -1).reduce((sum, d) => sum + d.cost, 0) / (7 * 24)
    : buckets.slice(-7).reduce((sum, b) => sum + b.total, 0) / Math.min(7, buckets.length);
  const showAverage = average > 0;
  get("avg-line").hidden = get("avg-label").hidden = !showAverage;
  if (showAverage) {
    const bottom = Math.min(height, Math.round(average / max * height));
    get("avg-line").style.bottom = bottom + "px";
    get("avg-label").style.bottom = bottom + 4 + "px";
    text("avg-label", `${hourly ? "7 day hourly average" : "7 day average"} ${money(average)}`);
  }
  const peak = buckets.reduce((a, b) => b.total > a.total ? b : a);
  get("chart").setAttribute("aria-label", `${hourly ? "Cost by hour today" : `Daily cost for the last ${range} days`}, stacked by tool. `
    + `Highest ${money(peak.total)} at ${peak.label}.${showAverage ? ` 7 day average ${money(average)}.` : ""}`);
}

function rankItem(name, sub, cost, meterParts, dotId) {
  const item = el("li");
  const label = el("span", "name");
  if (dotId) { const dot = swatch(dotId); dot.classList.add("dot"); label.append(dot); }
  const title = el("span", null, name);
  title.title = name;
  label.append(title);
  if (sub) label.append(el("span", "sub", sub));
  const bar = el("span", "meter");
  bar.setAttribute("aria-hidden", "true");
  for (const [className, width] of meterParts) {
    const part = el("i", className);
    part.style.width = Math.max(0, width).toFixed(1) + "%";
    bar.append(part);
  }
  item.append(label, el("span", "cost", money(cost)), bar);
  return item;
}

function topWithRest(rows, limit, restName) {
  if (rows.length <= limit + 1) return rows;
  const rest = rows.slice(limit);
  return [...rows.slice(0, limit), {
    name: restName(rest.length), rest: true,
    cost: rest.reduce((sum, r) => sum + r.cost, 0),
    tools: [...new Set(rest.flatMap(r => r.tools ?? []))],
    sessions: rest.reduce((sum, r) => sum + (r.sessions ?? 0), 0),
    bySource: Object.fromEntries(TOOL_IDS.map(id => [id, rest.reduce((sum, r) => sum + (r.bySource?.[id] ?? 0), 0)])),
  }];
}

function renderModels() {
  const models = (state.models ?? []).filter(m => m.cost > 0);
  const vital = models.filter(m => m.vital).length;
  text("vital-note", models.length ? `${count(vital)} of ${plural(models.length, "model makes", "models make")} up 80% of the cost` : "Models appear here after their first priced call.");
  const top = Math.max(...models.map(m => m.cost), 0) || 1;
  get("models").replaceChildren(...topWithRest(models, 6, n => `${n} other models`).map(m => {
    const width = Math.max(2, m.cost / top * 100);
    const item = rankItem(m.name, (m.tools ?? []).join(", "), m.cost, [[m.vital ? "vital" : "minor", width]], toolId(m.tools?.[0]));
    if (m.vital) item.querySelector(".name").append(el("span", "sr", "Part of the top 80%"));
    return item;
  }));
}

function renderProjects() {
  const projects = (state.projects ?? []).filter(p => p.cost > 0);
  const top = Math.max(...projects.map(p => p.cost), 0) || 1;
  get("projects").replaceChildren(...topWithRest(projects, 5, n => `${n} other folders`).map(p =>
    rankItem(p.name ?? "No folder", plural(p.sessions ?? 0, "session", "sessions"), p.cost,
      TOOL_IDS.map(id => ["t-" + id, (p.bySource?.[id] ?? 0) / top * 100]).filter(([, w]) => w > 0))));
  if (!projects.length) get("projects").append(el("li", "note", "Projects appear here after their first priced session."));
}

function renderInsights() {
  const { insights = {}, totals = {} } = state;
  const span = range === 1 ? "today" : `these ${range} days`;
  if (insights.cacheRate > 0) {
    text("cache-big", `Saved you ${money(insights.cacheSaved)}`);
    const times = totals.cost > 0 ? (totals.cost + (insights.cacheSaved ?? 0)) / totals.cost : null;
    text("cache-note", `${percent(insights.cacheRate)} of input came from cache.` + (times >= 1.1 ? ` Without it ${span} would have cost ${times.toFixed(1)} times as much.` : ""));
  } else {
    text("cache-big", "No cache use yet");
    text("cache-note", `None of the input ${span} came from a prompt cache.`);
  }
  const top = insights.priciestSession;
  if (top) {
    text("priciest-big", `${money(top.cost)} in one session`);
    const length = top.endedAt ? `, ${duration(new Date(top.endedAt) - new Date(top.startedAt))}` : "";
    text("priciest-note", `${top.tool ?? TOOL_NAMES[top.source] ?? "A tool"} in ${top.folder ?? "no folder"}${length} on ${dayMonth.format(new Date(top.startedAt))}.`);
  } else {
    text("priciest-big", "Nothing yet");
    text("priciest-note", "Your most expensive session shows up here.");
  }
  const busiest = insights.busiest;
  if (busiest) {
    text("rhythm-big", `Busiest ${hourLabel(busiest.from)} to ${hourLabel(busiest.to)}`);
    const rhythm = state.rhythm ?? [];
    const all = rhythm.flat().reduce((a, b) => a + b, 0);
    const weekend = rhythm.slice(5).flat().reduce((a, b) => a + b, 0);
    const share = all ? weekend / all : 0;
    text("rhythm-note", `That stretch carries ${percent(busiest.share)} of spend. ` + (share < 0.1 ? "Weekends are quiet." : `Weekends carry ${percent(share)}.`));
  } else {
    text("rhythm-big", "Still learning");
    text("rhythm-note", "A few more days of use and your busiest hours show up here.");
  }
}

// Activity

function level(value, max) {
  if (!(value > 0) || !max) return "l0";
  const v = value / max;
  return v < 0.25 ? "l1" : v < 0.5 ? "l2" : v < 0.75 ? "l3" : "l4";
}

function renderActivity() {
  const sessions = state.sessions ?? [];
  text("activity-kicker", `182 days kept · ${plural(sessions.length, "session", "sessions")} ${range === 1 ? "today" : `in the last ${range} days`}`);
  for (const chip of document.querySelectorAll("[data-tool]")) chip.setAttribute("aria-pressed", String(chip.dataset.tool === tool));

  const days = state.calendar ?? [];
  const max = Math.max(0, ...days.map(d => d.cost));
  const cells = [];
  if (days.length) for (let i = (localDay(days[0].day).getDay() + 6) % 7; i > 0; i--) cells.push(el("span", "pad"));
  for (const day of days) {
    const cell = el("span", level(day.cost, max));
    cell.title = `${dayShort.format(localDay(day.day))}: ${money(day.cost)}`;
    cells.push(cell);
  }
  get("calendar").replaceChildren(...cells);
  const active = days.filter(d => d.cost > 0);
  get("calendar").setAttribute("aria-label", `Daily spend over the last 26 weeks. ${money(active.reduce((s, d) => s + d.cost, 0))} across ${plural(active.length, "active day", "active days")}.`);
  const { longestStreak, biggestDay } = state.insights ?? {};
  text("calendar-note", active.length
    ? `Longest streak: ${plural(longestStreak ?? 0, "day", "days in a row")}.` + (biggestDay ? ` Biggest day: ${money(biggestDay.cost)} on ${dayMonth.format(localDay(biggestDay.day))}.` : "")
    : "No usage in the last six months yet.");

  const rhythm = state.rhythm ?? [];
  const peak = Math.max(0, ...rhythm.flat());
  let best = null;
  const rows = rhythm.map((hours, d) => {
    const name = weekdayShort.format(new Date(2026, 0, 5 + d));
    const row = el("div", "row");
    row.append(el("span", null, name));
    hours.forEach((value, h) => {
      if (value === peak && peak > 0 && !best) best = `${name} ${hourLabel(h)}`;
      const cell = el("i", level(value, peak));
      cell.title = `${name} ${hourLabel(h)}: ${percent(value)}`;
      row.append(cell);
    });
    return row;
  });
  const axis = el("div", "hours");
  axis.setAttribute("aria-hidden", "true");
  axis.append(el("span"), ...[0, 6, 12, 18].map(h => el("span", null, hourLabel(h))));
  get("rhythm").replaceChildren(...rows, axis);
  get("rhythm").setAttribute("aria-label", best ? `Share of spend by weekday and hour. The busiest hour is ${best}.` : "Share of spend by weekday and hour. No usage yet.");

  renderSessions();
}

function renderSessions() {
  const query = get("session-search").value.trim().toLowerCase();
  const all = state.sessions ?? [];
  const rows = all.filter(s => (!tool || s.source === tool)
    && (!query || [s.folder, s.branch, s.model].some(v => v && v.toLowerCase().includes(query))));
  get("sessions").replaceChildren(...rows.slice(0, shown).map(s => {
    const row = el("tr");
    const where = el("td");
    where.className = "session";
    where.append(el("b", null, s.folder ?? "No folder"), el("span", "muted", ` · ${s.branch ?? "no branch"}`));
    const who = el("td");
    const label = el("span", "tool");
    label.append(swatch(s.source), s.tool ?? TOOL_NAMES[s.source] ?? s.source);
    who.append(label);
    const tokens = el("td", "num", compact((s.input ?? 0) + (s.output ?? 0)));
    if (s.input > 0) tokens.append(el("span", "sub", `${percent((s.cached ?? 0) / s.input)} cached`));
    row.append(where, who, el("td", null, s.model ?? "Unknown model"),
      el("td", "muted", started.format(new Date(s.startedAt))),
      el("td", "muted", s.endedAt ? duration(new Date(s.endedAt) - new Date(s.startedAt)) : ""),
      tokens, el("td", "num strong", money(s.cost)));
    return row;
  }));
  const empty = get("sessions-empty");
  empty.hidden = rows.length > 0;
  empty.textContent = all.length ? "No sessions match. Try another tool or a shorter search." : "No sessions in this range yet.";
  get("more-sessions").hidden = rows.length <= shown;
  text("more-sessions", `Show ${Math.min(50, rows.length - shown)} more`);
}

// Budgets

function renderBudgets() {
  const relay = state.relay ?? {};
  const paused = !!state.settings?.relayPaused;
  get("relay-on").checked = !paused;
  const line = get("relay-state");
  line.className = "note" + (relay.error ? " c-clay" : "");
  line.textContent = relay.error ? relay.error
    : paused ? "Paused. Apps pointed here get an error until you turn it back on."
    : relay.running ? `Running on 127.0.0.1:${relay.port}.` : "Not running.";
  const urls = relay.baseUrls ?? {};
  get("url-openai").value = urls.openai ?? "";
  get("url-anthropic").value = urls.anthropic ?? "";
  text("connect-snippet", `export OPENAI_BASE_URL=${urls.openai ?? ""}\nexport ANTHROPIC_BASE_URL=${urls.anthropic ?? ""}`);

  // Redrawing would discard a limit or price the user is typing.
  if (!get("caps").contains(document.activeElement)) renderCaps();
  if (!get("plans-form").contains(document.activeElement)) {
    get("plan-anthropic").value = state.plans?.anthropic?.monthly ?? "";
    get("plan-openai").value = state.plans?.openai?.monthly ?? "";
  }

  const recent = relay.recent ?? [];
  get("relay-calls-empty").hidden = recent.length > 0;
  get("relay-calls").replaceChildren(...recent.map(call => {
    const row = el("tr");
    const app = el("td", null, call.client);
    if (call.keyHint) app.append(el("span", "muted", " " + call.keyHint));
    const ok = call.status >= 200 && call.status < 300;
    const result = call.status === 429 ? "429 Stopped by limit" : ok ? `${call.status} OK` : `${call.status} Error`;
    row.append(el("td", "muted", clockSeconds.format(new Date(call.at))), app, el("td", null, call.model ?? call.endpoint),
      el("td", ok ? null : "c-clay", result), el("td", "num muted", call.milliseconds == null ? "" : `${number.format(call.milliseconds)} ms`),
      el("td", "num strong", money(call.cost)));
    return row;
  }));
}

function renderCaps() {
  const budgets = state.budgets ?? [];
  get("caps-empty").hidden = budgets.length > 0;
  get("caps").replaceChildren(...budgets.map((b, i) => {
    const row = el("div", "cap");
    const info = el("div");
    info.append(el("p", "who", b.client));
    let line;
    if (b.cap && b.stopped) line = `${money(b.spent)} of ${money(b.cap)}. Stopped until older calls age out of the last 24 hours.`;
    else if (b.cap) line = `${money(Math.max(0, b.cap - b.spent))} left of ${money(b.cap)} in the last 24 hours`;
    else if (b.spent > 0) line = `${money(b.spent)} in the last 24 hours. No limit set`;
    else line = "No calls in the last 24 hours. No limit set";
    if (b.unpriced) line += `. ${plural(b.unpriced, "call has no price and is", "calls have no price and are")} not counted`;
    info.append(el("p", "note", line));

    const form = el("form");
    form.autocomplete = "off";
    if (b.stopped) form.append(el("span", "chip stop", "Stopped"));
    const id = "cap-" + i;
    const label = el("label", null, "Limit $");
    label.htmlFor = id;
    const input = el("input");
    Object.assign(input, { id, type: "number", min: "0.01", max: "100000", step: "0.01", placeholder: "None", value: b.cap ?? "" });
    input.setAttribute("aria-label", `Daily limit in dollars for ${b.client}`);
    const save = el("button", "btn", "Save");
    save.type = "submit";
    save.setAttribute("aria-label", `Save daily limit for ${b.client}`);
    form.append(label, input, save);
    form.addEventListener("submit", event => {
      event.preventDefault();
      const value = input.value === "" ? null : Number(input.value);
      void act(save, async () => { await harbor.setCap(b.client, value); document.activeElement?.blur(); },
        value == null ? `Removed the limit for ${b.client}.` : `Saved a daily limit of ${money(value)} for ${b.client}.`);
    });
    row.append(info, form);

    if (b.cap) {
      const ratio = b.spent / b.cap;
      const track = el("div", "track");
      track.setAttribute("role", "meter");
      track.setAttribute("aria-label", `${b.client} spend against its daily limit`);
      track.setAttribute("aria-valuemin", "0");
      track.setAttribute("aria-valuemax", String(b.cap));
      track.setAttribute("aria-valuenow", String(Math.min(b.spent, b.cap)));
      track.setAttribute("aria-valuetext", `${money(b.spent)} of ${money(b.cap)}`);
      const fill = el("i", ratio >= 1 ? "fill-clay" : ratio >= 0.75 ? "fill-amber" : "");
      fill.style.width = Math.min(100, ratio * 100).toFixed(1) + "%";
      track.append(fill);
      row.append(track);
    }
    return row;
  }));
}

// Sources and settings

function renderSettings() {
  const settings = state.settings ?? {};
  const enabled = settings.sources ?? {};
  const relay = state.relay ?? {};
  const items = (state.sources ?? []).map(source => {
    const item = el("li");
    const body = el("div", "body");
    const title = el("p", null, source.name);
    const on = enabled[source.id] !== false;
    title.append(el("span", source.error ? "chip stop" : !on || source.reading || !source.found ? "chip off" : "chip",
      source.error ? "Problem" : !on ? "Off" : source.reading ? "Reading" : !source.found ? "Not found" : "Found"));
    body.append(title);
    const where = el("p");
    where.append(el("code", null, source.roots?.[0] ?? "No folder"), " · ",
      source.reading ? readingText(source) : source.found
        ? `${plural(source.files ?? 0, "file", "files")} · ${plural(source.rows ?? 0, "call", "calls")}${source.lastAt ? " · latest " + ago(source.lastAt) : ""}`
        : on ? "Not on this computer" : "Turned off");
    body.append(where);
    if (source.error) body.append(el("p", "error", source.error));
    const label = el("label", "switch", "Read");
    const toggle = el("input");
    Object.assign(toggle, { type: "checkbox", checked: on });
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-label", `Read ${source.name} logs`);
    toggle.addEventListener("change", () => void act(null, () => harbor.setSetting("source:" + source.id, toggle.checked),
      toggle.checked ? `Reading ${source.name} again.` : `Stopped reading ${source.name}. Numbers already counted stay.`));
    label.prepend(toggle);
    item.append(swatch(source.id), body, label);
    return item;
  });
  const relayItem = el("li");
  const relayBody = el("div", "body");
  const relayTitle = el("p", null, "API keys through the relay");
  relayTitle.append(el("span", relay.running && !settings.relayPaused ? "chip" : "chip off", relay.error ? "Off" : settings.relayPaused ? "Paused" : relay.running ? "On" : "Off"));
  const relayWhere = el("p");
  const link = el("a", null, "limits in Budgets");
  link.href = "#budgets";
  relayWhere.append(el("code", null, relay.port ? `127.0.0.1:${relay.port}` : "Not running"), " · ", link);
  relayBody.append(relayTitle, relayWhere);
  relayItem.append(swatch("relay"), relayBody);
  get("sources").replaceChildren(...items, relayItem);

  const prices = state.prices ?? {};
  const source = /litellm/i.test(prices.source ?? "") || !prices.source ? "the open LiteLLM price list" : prices.source;
  text("prices-meta", [`From ${source}`, prices.updatedAt ? `updated ${dateTime.format(new Date(prices.updatedAt))}` : null,
    prices.models ? plural(prices.models, "model", "models") : null, "USD per 1 million tokens"].filter(Boolean).join(" · "));
  get("auto-prices").checked = settings.autoPrices ?? prices.autoUpdate ?? true;
  const unpriced = prices.unpriced ?? [];
  get("unpriced").hidden = !unpriced.length;
  text("unpriced-title", `${plural(unpriced.length, "model has", "models have")} no price yet`);
  get("unpriced-list").replaceChildren(...unpriced.map(u => {
    const item = el("li");
    const what = el("span");
    what.append(el("code", null, u.model), el("span", "note", ` · ${plural(u.calls, "call", "calls")}`));
    const add = el("button", "btn small", "Add a price");
    add.type = "button";
    add.setAttribute("aria-label", `Add a price for ${u.model}`);
    add.addEventListener("click", () => {
      pendingPrices.add(u.model);
      renderOverrides(true);
      document.querySelector(`[data-model="${CSS.escape(u.model)}"] input`)?.focus();
    });
    item.append(what, add);
    return item;
  }));
  renderOverrides();

  const saved = !!settings.adminKeySaved?.openai;
  get("admin-key").placeholder = saved ? "Saved. Paste a new key to replace it" : "sk-admin-…";
  if (!projectEdited) get("project-id").value = state.official?.project ?? "";
  const official = state.official;
  if (official) {
    const charged = (official.costs ?? []).reduce((sum, day) => sum + day.micros, 0) / 1e6;
    const usage = official.usage ?? {};
    text("bill-report", `Last synced ${ago(official.checkedAt)}. OpenAI charged ${money(charged)} for the ${official.project ? "project" : "whole organization"} over the 7 days to ${dayMonth.format(new Date(official.end))}: ${plural(usage.requests ?? 0, "request", "requests")}, ${compact(usage.input)} input and ${compact(usage.output)} output tokens.`);
  } else text("bill-report", saved ? "Key saved. Press Save and sync to read the last 7 days." : "Not synced yet.");

  const login = get("open-at-login");
  login.checked = !!settings.openAtLogin;
  login.disabled = settings.loginItemSupported === false;
  get("login-note").hidden = settings.loginItemSupported !== false;
  get("tray-title").checked = !!settings.trayTitle;
  text("version", `Usage Harbor ${state.version ?? ""} · no account, no telemetry, MIT license`);
}

function renderOverrides(force) {
  const body = get("overrides");
  if (!force && body.contains(document.activeElement)) return;
  const overrides = state.prices?.overrides ?? [];
  const known = new Set(overrides.map(o => o.model));
  const rows = [...overrides, ...[...pendingPrices].filter(m => !known.has(m)).map(model => ({ model, pending: true }))];
  get("overrides-empty").hidden = rows.length > 0;
  body.replaceChildren(...rows.map((price, i) => {
    const row = el("tr");
    row.dataset.model = price.model;
    const formId = "price-form-" + i;
    const name = el("td");
    name.append(el("code", null, price.model));
    row.append(name);
    const inputs = {};
    for (const [field, label] of [["input", "Input"], ["cached", "Cache read"], ["output", "Output"]]) {
      const cell = el("td");
      const input = el("input");
      Object.assign(input, { type: "number", min: "0", max: "10000", step: "any", value: price[field] ?? "" });
      input.setAttribute("form", formId);
      input.setAttribute("aria-label", `${label} price for ${price.model}`);
      inputs[field] = input;
      cell.append(input);
      row.append(cell);
    }
    const actions = el("td", "row-actions");
    const form = el("form");
    form.id = formId;
    const save = el("button", "btn small", "Save");
    save.type = "submit";
    save.setAttribute("aria-label", `Save prices for ${price.model}`);
    const remove = el("button", "btn small", price.pending ? "Cancel" : "Remove");
    remove.type = "button";
    remove.setAttribute("aria-label", `${price.pending ? "Cancel price for" : "Remove your price for"} ${price.model}`);
    form.append(save, remove);
    actions.append(form);
    row.append(actions);
    const value = field => inputs[field].value === "" ? null : Number(inputs[field].value);
    form.addEventListener("submit", event => {
      event.preventDefault();
      void act(save, async () => {
        await harbor.savePrice(price.model, value("input"), value("cached"), value("output"));
        pendingPrices.delete(price.model);
        document.activeElement?.blur();
      }, `Saved prices for ${price.model}.`);
    });
    remove.addEventListener("click", () => {
      if (price.pending) { pendingPrices.delete(price.model); renderOverrides(true); return; }
      void act(remove, async () => { await harbor.savePrice(price.model, null, null, null); document.activeElement?.blur(); },
        `Removed your price for ${price.model}. The list price applies again.`);
    });
    return row;
  }));
}

// First run

function badgeIcon(path) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [k, v] of Object.entries({ width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    "stroke-width": 2.2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
  const line = document.createElementNS(ns, "path");
  line.setAttribute("d", path);
  svg.append(line);
  return svg;
}

function foundItem(id, name, detail, status, later) {
  const item = el("li");
  const badge = el("span", later ? "badge later" : "badge");
  badge.append(badgeIcon(later ? "M12 5v14M5 12h14" : "M5 12l5 5 9-10"));
  const body = el("div", "body");
  const title = el("p");
  title.append(swatch(id), name);
  body.append(title, el("p", null, detail));
  item.append(badge, body, el("span", later ? "state later" : "state", status));
  return item;
}

// Sources are read one after another, so the one in progress shows its files and the others their calls so far.
function readingText(source) {
  const progress = state.importing;
  const calls = source.rows ? ` · ${plural(source.rows, "call", "calls")} so far` : "";
  if (progress?.source === source.id) return `Reading ${number.format(progress.done)} of ${plural(progress.total, "file", "files")}${calls}`;
  return source.rows ? `${plural(source.rows, "call", "calls")} so far` : "Waiting to read";
}

function renderOnboarding() {
  const sources = state.sources ?? [];
  get("found").replaceChildren(...sources.map(s => foundItem(s.id, s.name,
    s.reading ? readingText(s) : s.found ? `${plural(s.files ?? 0, "log file", "log files")} · ${plural(s.rows ?? 0, "model call", "model calls")}` : "Not found on this computer",
    s.reading ? "Reading" : s.found ? "Done" : "Not found", !s.found)),
  foundItem("relay", "API keys through the relay", "Optional. Hard daily limits for scripts and apps that use an API key", "Set up later", true));
  const settings = state.settings ?? {};
  get("ob-login").checked = !!settings.openAtLogin;
  get("ob-login").disabled = settings.loginItemSupported === false;
  get("ob-tray").checked = !!settings.trayTitle;
}

// Events

window.addEventListener("hashchange", () => route(true));
for (const button of document.querySelectorAll("[data-range]")) {
  button.addEventListener("click", () => { range = Number(button.dataset.range); shown = 50; void refresh(); });
}
for (const chip of document.querySelectorAll("[data-tool]")) {
  chip.addEventListener("click", () => { tool = chip.dataset.tool; shown = 50; renderActivity(); });
}
get("session-search").addEventListener("input", () => { shown = 50; renderSessions(); });
get("more-sessions").addEventListener("click", () => { shown += 50; renderSessions(); });

for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", () => {
    const input = get(button.dataset.copy);
    input.focus();
    input.select();
    if (input.value && document.execCommand("copy")) say("Copied.");
    button.focus();
  });
}
get("relay-on").addEventListener("change", event => void act(null, () => harbor.setSetting("relayPaused", !event.target.checked),
  event.target.checked ? "The relay is on." : "The relay is paused."));
get("plans-form").addEventListener("submit", event => {
  event.preventDefault();
  const value = id => get(id).value === "" ? null : Number(get(id).value);
  void act(event.submitter, async () => {
    await harbor.setPlan("anthropic", value("plan-anthropic"));
    await harbor.setPlan("openai", value("plan-openai"));
    document.activeElement?.blur();
  }, "Saved what your plans cost.");
});

get("import-now").addEventListener("click", event => void act(event.currentTarget, () => harbor.importNow(), "Read the latest logs."));
get("auto-prices").addEventListener("change", event => void act(null, () => harbor.setSetting("autoPrices", event.target.checked),
  event.target.checked ? "Prices update once a day." : "Prices stay as they are until you update them."));
get("update-prices").addEventListener("click", event => void act(event.currentTarget, () => harbor.updatePrices(), "Prices are up to date."));
get("project-id").addEventListener("input", () => { projectEdited = true; });
get("bill-form").addEventListener("submit", event => {
  event.preventDefault();
  const field = get("admin-key");
  const key = field.value.trim();
  field.value = "";
  void act(get("bill-save"), async () => {
    if (key) await harbor.saveAdminKey(key);
    else if (!state.settings?.adminKeySaved?.openai) throw new Error("Paste an Admin key first.");
    await harbor.readReport(get("project-id").value.trim());
    projectEdited = false;
  }, "Synced with OpenAI.");
});
get("open-at-login").addEventListener("change", event => void act(null, () => harbor.setSetting("openAtLogin", event.target.checked)));
get("tray-title").addEventListener("change", event => void act(null, () => harbor.setSetting("trayTitle", event.target.checked)));
get("export-csv").addEventListener("click", event => void act(event.currentTarget, () => harbor.exportCsv()));
get("show-folder").addEventListener("click", event => void act(event.currentTarget, () => harbor.showDataFolder()));

get("ob-login").addEventListener("change", event => void act(null, () => harbor.setSetting("openAtLogin", event.target.checked)));
get("ob-tray").addEventListener("change", event => void act(null, () => harbor.setSetting("trayTitle", event.target.checked)));
get("finish").addEventListener("click", event => {
  history.replaceState(null, "", "#overview");
  route(false);
  void act(event.currentTarget, () => harbor.finishOnboarding());
});

harbor.onChange(refresh);
setInterval(() => { if (state && !state.firstRun) renderStatus(); }, 30000);
route(false);
void refresh();
