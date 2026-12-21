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
const fullDay = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

const count = value => value == null ? "0" : number.format(value);
const compact = value => compactFormat.format(value || 0);
const percent = value => value > 0 && value < 0.01 ? "<1%" : percentFormat.format(value || 0);
function money(value) {
  if (value == null) return "$0.00";
  // Sub-cent costs keep four decimals so they do not round to $0.00.
  if (value > 0 && value < 0.0001) return "<$0.0001";
  return (value > 0 && value < 0.01 ? precise : dollars).format(value);
}
// Calls with no price yet read No price, as $0.00 would say they were free.
const noPrice = item => item?.unpriced > 0 && !(item.cost > 0);
const costText = item => noPrice(item) ? "No price" : money(item?.cost);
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

// Day buckets arrive as YYYY-MM-DD in local time. Hour buckets read from their start, in the clock style the rest of the page uses.
function bucketLabel(bucket) {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(bucket.label ?? "");
  if (day) return shortDay.format(new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])));
  return bucket.start ? clock.format(new Date(bucket.start)) : bucket.label ?? "";
}

function el(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content != null) node.textContent = content;
  return node;
}

let TOOL_IDS = ["claude-code", "codex", "opencode", "gemini", "copilot", "cline", "qwen", "relay"];
// Names arrive with each state, so the main process's source list is the only one. These cover the first paint.
const TOOL_NAMES = { "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", gemini: "Gemini CLI", copilot: "Copilot CLI",
  cline: "Cline, Roo Code, Kilo Code", qwen: "Qwen Code", relay: "API via relay" };
// Tools with a colour of their own. The rest share a neutral one, so charts stay readable with dozens of tools.
const COLOURED = new Set(TOOL_IDS);
// Models a tool runs for itself that have no public price. Nobody can price them, so they are named instead of asked for.
const NO_PUBLIC_PRICE = { "codex-auto-review": "Codex's approval reviewer" };
const tone = id => "t-" + (COLOURED.has(id) ? id : "muted");
const swatch = id => { const s = el("span", "swatch " + tone(id)); s.setAttribute("aria-hidden", "true"); return s; };

// The files in icons/, named by source id or maker. test/ui-insight.test.cjs keeps this list in step with the folder.
const ICONS = new Set(["amp", "antigravity", "claude-code", "cline", "codebuddy", "codex", "command-code", "copilot-chat", "copilot",
  "gemini", "goose", "grok-build", "ibm-bob", "junie", "kilo-cli", "kimi", "maker-anthropic", "maker-deepseek", "maker-google", "maker-meta",
  "maker-mistral", "maker-moonshot", "maker-openai", "maker-qwen", "maker-xai", "maker-zhipu", "mistral-vibe", "openclaw", "opencode", "pi",
  "qwen", "zcode", "zed"]);
// Every drawn mark is a mask in the text colour, so all of them look alike in both themes and the colour dot names the series.
// Marks only name each tool, and an owner who asks gets a letter mark instead (icons/NOTICE.md).
function logo(file, name) {
  let mark;
  if (ICONS.has(file)) { mark = el("i", "logo mask"); mark.style.maskImage = `url("icons/${file}.svg")`; }
  else mark = el("i", "logo letter", (String(name ?? "").trim()[0] ?? "?").toUpperCase());
  mark.setAttribute("aria-hidden", "true");
  return mark;
}
const MAKERS = [[/claude/, "anthropic"], [/^(gpt|o\d|codex)/, "openai"], [/^gemini/, "google"], [/^grok/, "xai"], [/^qwen/, "qwen"],
  [/^deepseek/, "deepseek"], [/^(kimi|moonshot)/, "moonshot"], [/^(mistral|devstral|codestral)/, "mistral"], [/^glm/, "zhipu"], [/^llama/, "meta"]];
// Routed ids such as anthropic/claude-x or meta-llama/llama-3 name the model after the last slash.
const makerLogo = model => {
  const id = String(model ?? "").toLowerCase().split("/").pop();
  const maker = MAKERS.find(([pattern]) => pattern.test(id))?.[1];
  return logo(maker && "maker-" + maker, model);
};
const VIA_NAMES = { cli: "CLI", vscode: "VS Code", desktop: "Desktop app", "t3-code": "T3 Code", sdk: "SDK" };
const viaName = via => VIA_NAMES[via] ?? via;
const viaChip = via => el("span", "chip off via", viaName(via));

let state;
let range = 30;
let tool = "";
let app = "";
let shown = 50;
let projectEdited = false;
let windowPick = "claude";
let shell = /Win/.test(navigator.platform) ? "windows" : "posix";
let windowUseOpen = true;
let relayDetailsOpen = null;
let planAccountsOpen = null;
let toastTimer = null;
const expanded = new Set();
const pendingPrices = new Set();

function say(message, isError = false) {
  const status = get("status");
  clearTimeout(toastTimer);
  status.textContent = message;
  status.classList.toggle("error", isError);
  if (message) {
    toastTimer = setTimeout(() => {
      if (status.textContent === message) {
        status.textContent = "";
        status.classList.remove("error");
      }
    }, isError ? 5000 : 3200);
    toastTimer?.unref?.();
  }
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

// A redraw can remove the control that had focus, so focus goes to the control drawn with the same key, or else a nearby one.
function refocus(key, fallback) {
  if (document.activeElement && document.activeElement !== document.body) return;
  (key && document.querySelector(`[data-key="${CSS.escape(key)}"]`) || fallback && get(fallback))?.focus();
}

// The update banner's words for this system. Update and restart fetches and checks the file itself, so it involves
// no browser download and no system prompt. Finder will not replace an app that is still running, so the Mac download
// note says to quit from the menu bar first. The install script is the other way to update. On Linux it runs sudo
// apt-get, which can ask for a password, so only macOS and Windows say "No prompt".
function updateWords({ version: next, download, restart, error, scoop, scoopCommand }, platform) {
  if (scoop) return { text: `Usage Harbor ${next} is out.`, note: "Run this in PowerShell to update.", command: scoopCommand };
  const mac = /Mac/.test(platform);
  const windows = /Win/.test(platform);
  let about = "";
  if (error) about = ` The update did not finish: ${error.replace(/\.?$/, ".")} Nothing changed. Try again, or use the line below.`;
  else if (restart) about = " Update and restart downloads it from GitHub, checks it against the release's checksums and opens the new version. Your history and settings stay.";
  else if (!download) about = " This release has no installer for this computer yet.";
  else if (mac) about = " With the download, quit Usage Harbor from the menu bar before you replace it in Applications. macOS then asks you to allow it once more in Privacy & Security, as it did the first time.";
  let note = "Run this in Terminal to install or update. sudo may ask for your password.";
  if (restart) note = `Or run this in ${windows ? "PowerShell" : "Terminal"} to install or update.`;
  else if (!download) note = windows ? "No prompt: run this in PowerShell to install or update." : mac ? "No prompt: run this in Terminal to install or update." : note;
  else if (windows) note = "No prompt: run this in PowerShell to install or update.";
  else if (mac) note = "Or skip the download, and the prompt: run this in Terminal to install or update.";
  const command = windows ? "irm https://usage-harbor.vercel.app/install.ps1 | iex" : "curl -fsSL https://usage-harbor.vercel.app/install.sh | sh";
  return { text: `Usage Harbor ${next} is out.${about}`, note, command };
}

// Motion. Only a scope change the person makes morphs. Background redraws, a hidden window and reduced motion land at once.
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
function syncAmbient(focused = typeof document.hasFocus === "function" ? document.hasFocus() : true) {
  document.body.classList.toggle("ambient-paused", Boolean(document.hidden) || !focused);
}
window.addEventListener("blur", () => syncAmbient(false));
window.addEventListener("focus", () => syncAmbient(true));
document.addEventListener("visibilitychange", () => syncAmbient());
syncAmbient();
let morphing = false;
function morph(update) {
  if (!document.startViewTransition || document.hidden || reducedMotion.matches) return update();
  // A newer morph or a duplicate name skips this one, and the update still runs, so the rejection is expected.
  document.startViewTransition(() => {
    morphing = true;
    try { update(); } finally { morphing = false; }
  }).ready.catch(() => {});
}
// While a morph runs the browser sends every click to the page root, so a quick second pick would be lost. The morph
// ends at once and the click goes on to what is under the pointer, so the last pick wins.
document.addEventListener("click", event => {
  const transition = document.activeViewTransition;
  if (!transition || event.target !== document.documentElement) return;
  transition.skipTransition();
  transition.finished.then(() => document.elementFromPoint(event.clientX, event.clientY)?.click()).catch(() => {});
});

// cubic-bezier(0.2, 0, 0, 1), the --ease curve. Its x climbs steadily with t, so halving finds t for a given x.
function ease(x) {
  let lo = 0, hi = 1, t = x;
  for (let i = 0; i < 24; i++) {
    t = (lo + hi) / 2;
    if (0.6 * t * (1 - t) ** 2 + t ** 3 < x) lo = t; else hi = t;
  }
  return t * t * (3 - 2 * t);
}

// Inside a morph a total or a percentage rolls from what it showed to its new value. Anywhere else it is set at once.
const rolled = new Map();
function roll(node, key, value, format) {
  const from = rolled.get(key);
  rolled.set(key, value);
  node.textContent = format(value);
  if (!morphing || from == null || from === value) return;
  const ms = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--t-roll"));
  const start = performance.now();
  const step = now => {
    // A newer value or a redraw owns the number from here.
    if (!node.isConnected || rolled.get(key) !== value) return;
    const p = Math.min(1, (now - start) / ms);
    node.textContent = format(p < 1 ? from + (value - from) * ease(p) : value);
    if (p < 1) requestAnimationFrame(step);
  };
  node.textContent = format(from);
  requestAnimationFrame(step);
}

let latest = 0;
async function refresh(moved = false) {
  const ticket = ++latest;
  try {
    const next = await harbor.state(range);
    if (ticket !== latest) return;
    state = next;
    void recheckRun();
    for (const source of next.sources ?? []) if (!source.account) TOOL_NAMES[source.id] = source.name;
    TOOL_IDS = [...Object.keys(TOOL_NAMES).filter(id => id !== "relay"), "relay"];
    // The new scope's data is already here, so the transition freezes the page only for the synchronous redraw.
    if (moved) morph(render); else render();
  } catch (error) {
    if (!state) get("shell").hidden = false;
    say(errorText(error), true);
  }
}

function render() {
  if (state.comparisonRanges) {
    const picker = get("comparison-range");
    const selected = Number(picker.value) || 30;
    picker.replaceChildren(...state.comparisonRanges.map(days => {
      const option = el("option", null, days === 1 ? "24 hours" : `${days} days`);
      option.value = String(days);
      return option;
    }));
    picker.value = String(state.comparisonRanges.includes(selected) ? selected : 30);
  }
  const activeKey = document.activeElement?.dataset?.key;
  const firstRun = !!state.firstRun;
  get("shell").hidden = firstRun;
  get("onboarding").hidden = !firstRun;
  if (firstRun) return renderOnboarding();
  get("issue").hidden = !state.issue;
  text("issue", state.issue || "");
  get("update").hidden = !state.update;
  // Every unsigned macOS download needs the same one-time permission, so the notice says so before it surprises.
  if (state.update) {
    const { version: next, restart, progress } = state.update;
    const words = updateWords(state.update, navigator.platform);
    text("update-text", words.text);
    // With this system's installer known, the button downloads it and the notes sit beside it. Without, it opens the notes.
    text("open-release", state.update.download ? `Download ${next}` : "See what is new");
    get("open-release").hidden = restart || state.update.scoop;
    get("open-release-notes").hidden = !state.update.download;
    const install = get("install-update");
    install.hidden = !restart;
    install.disabled = Boolean(progress);
    text("install-update", !progress ? "Update and restart" : progress.step === "download" ? `Downloading ${Math.round(progress.share * 100)}%` : "Installing…");
    text("install-note", words.note);
    text("install-command", words.command);
  }
  // One banner at a time: the survey prompt waits while a newer release is on offer.
  get("whats-new").hidden = !state.whatsNew;
  get("whats-new-warning").hidden = !document.getElementById("run-out-warning") || state.settings?.runOutWarning === "off";
  get("whats-new-warning-off").disabled = !document.getElementById("run-out-warning");
  get("survey").hidden = !state.survey || !!state.update || !!state.whatsNew;
  renderStatus();
  renderOverview();
  renderActivity();
  renderSuggestions();
  void loadSuggestions();
  renderCompareModels(state.settings ?? {});
  renderBudgets();
  renderSettings();
  renderNewFeatureStates(state);
  if (activeKey) refocus(activeKey);
}

// Navigation

const VIEWS = ["overview", "activity", "suggestions", "compare", "planner", "budgets", "settings"];
function route(moveFocus) {
  const view = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "overview";
  for (const name of VIEWS) get("view-" + name).hidden = name !== view;
  void loadSuggestions();
  if (view === "planner") for (const open of plannerCards) void open();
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
  renderProviderStatus();
  const { totals = {}, insights = {} } = state;
  text("today", weekdayDate.format(new Date()));
  for (const radio of document.querySelectorAll("[name=range]")) radio.checked = Number(radio.value) === range;
  const sources = state.sources ?? [];
  get("no-sources").hidden = sources.some(s => s.found || s.reading);

  const span = range === 1 ? "Today" : `Last ${range} days`;
  text("cost-title", `${span} at API prices`);
  roll(get("cost"), "cost", totals.cost ?? 0, money);
  const note = get("cost-note");
  note.replaceChildren();
  if (totals.previousCost > 0) {
    const change = totals.cost / totals.previousCost - 1;
    const before = range === 1 ? "yesterday" : `the ${range} days before`;
    if (Math.abs(change) < 0.005) note.append(`About the same as ${before} · `);
    else note.append(el("b", change > 0 ? "more" : "less", `${percent(Math.abs(change))} ${change > 0 ? "more" : "less"}`), ` than ${before} · `);
  }
  note.append(plural(totals.calls ?? 0, "model call", "model calls"));
  const internal = (state.models ?? []).filter(m => NO_PUBLIC_PRICE[m.name] && m.unpriced > 0);
  const internalCalls = internal.reduce((sum, m) => sum + m.unpriced, 0);
  const missing = (totals.unpriced ?? 0) - internalCalls;
  get("unpriced-note").hidden = !totals.unpriced;
  get("unpriced-link").hidden = missing <= 0;
  text("unpriced-text", internalCalls > 0
    ? `The total leaves out ${plural(internalCalls, "call", "calls")} from ${internal.map(m => NO_PUBLIC_PRICE[m.name]).join(" and ")}, which has no public price${
      missing > 0 ? `, and ${plural(missing, "more call", "more calls")} with no price yet.` : "."}`
    : `${plural(missing, "call has", "calls have")} no price yet, so the total leaves ${missing === 1 ? "it" : "them"} out.`);

  const plans = state.plans ?? {};
  const planAccounts = state.planAccounts ?? [];
  const providerMonthly = p => {
    const mine = planAccounts.filter(a => a.provider === p);
    if (mine.some(a => a.monthly != null)) {
      const def = plans[p]?.monthly ?? 0;
      return mine.reduce((sum, a) => sum + (a.monthly != null ? a.monthly : def), 0);
    }
    return plans[p]?.monthly ?? 0;
  };
  const paid = ["anthropic", "openai"].filter(p => providerMonthly(p) > 0);
  get("plan-empty").hidden = paid.length > 0;
  get("plan-note").hidden = !paid.length;
  if (paid.length) {
    const monthly = paid.reduce((sum, p) => sum + providerMonthly(p), 0);
    const value = paid.reduce((sum, p) => sum + (plans[p]?.value ?? 0), 0);
    text("plan-ratio", `${planRatio(value / monthly)}×`);
    const tools = paid.map(p => p === "anthropic" ? "Claude Code" : "Codex").join(" and ");
    text("plan-note", `Your plans cost ${money(monthly)} a month. ${tools} used ${money(value)} at API prices in the last 30 days.`);
  } else text("plan-ratio", "");

  const forecast = insights.forecast;
  const weeks = Math.round((insights.forecastDays ?? 56) / 7);
  text("forecast", forecast ? money(forecast.expected) : "Not yet");
  // A range from nothing to several times the estimate says nothing, so it gives way to a plain warning.
  const wide = forecast && (forecast.low <= 0 || forecast.high > 3 * forecast.expected);
  text("forecast-note", forecast
    ? `${wide ? `A rough guess from your last ${weeks} weeks, because your spend swings a lot from day to day.`
      : `Likely between ${money(forecast.low)} and ${money(forecast.high)}, from your last ${weeks} weeks.`}${insights.forecastUnpriced ? " Calls without a price are left out." : ""}`
    : `A forecast needs ${weeks} weeks of history. You have ${plural(insights.historyDays ?? 0, "day", "days")} so far.`);

  renderActiveSessions();
  renderLimits();
  renderServerLimits();
  renderChart();
  renderModels();
  renderProjects();
  renderInsights();
}

function renderActiveSessions() {
  const active = state.activeSessions ?? [];
  const card = get("active-sessions");
  card.hidden = !active.length;
  if (!active.length) return;
  get("active-list").replaceChildren(...active.map(s => {
    const pill = el("button", "active-pill");
    pill.type = "button";
    pill.dataset.key = `active:${s.source}:${s.session}`;
    const dot = el("span", "dot");
    dot.setAttribute("aria-hidden", "true");
    const name = el("b", null, s.project ?? s.tool ?? TOOL_NAMES[s.source] ?? s.source);
    const meta = el("span", "muted", [s.model, s.calls ? plural(s.calls, "call", "calls") : null, costText(s)].filter(Boolean).join(" · "));
    pill.append(dot, name, meta);
    pill.addEventListener("click", () => showSession({
      id: s.session, source: s.source, tool: s.tool, account: s.account, folder: s.project, branch: s.branch,
      model: s.model, via: s.via, cost: s.cost, startedAt: s.lastAt, input: 0, cached: 0, output: 0,
    }));
    return pill;
  }));
}

// One decimal would read 0.0× under 0.1×, so small values keep two significant digits.
function planRatio(ratio) {
  if (ratio >= 0.1) return ratio.toFixed(1);
  return ratio > 0 ? ratio.toLocaleString("en-US", { maximumSignificantDigits: 2 }) : "0";
}

const limitTools = () => Object.entries(state.limitSources ?? {}).map(([key, source]) => [key, source, TOOL_NAMES[source] ?? source]);

function renderProviderStatus() {
  const tools = typeof limitTools === "function" ? limitTools() : LIMIT_TOOLS;
  const incidents = tools.filter(([key]) => state.providerStatus?.[key] === true).map(([, , name]) => name);
  const banner = get("provider-status-banner");
  banner.hidden = incidents.length === 0;
  banner.textContent = incidents.length ? `Service incident: ${incidents.join(", ")}` : "";
}

function fillMeter(track, value, label, tone) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  track.setAttribute("role", "meter");
  track.setAttribute("aria-valuemin", "0");
  track.setAttribute("aria-valuemax", "100");
  track.setAttribute("aria-valuenow", String(clamped));
  track.setAttribute("aria-valuetext", label);
  const fill = el("i", tone ? "fill-" + tone : "");
  fill.style.width = clamped + "%";
  track.replaceChildren(fill);
  return track;
}

// Rounded for a sentence: "40 minutes", "2 hours", "3 days".
function span(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 90) return plural(Math.max(1, minutes), "minute", "minutes");
  if (minutes < 48 * 60) return plural(Math.round(minutes / 60), "hour", "hours");
  return plural(Math.round(minutes / 1440), "day", "days");
}

// Six or more days away a weekday alone could name two dates, as with Copilot's monthly reset, so the date shows instead.
function when(value) {
  const date = new Date(value);
  if (date.toDateString() === new Date().toDateString()) return clock.format(date);
  return Math.abs(date - Date.now()) >= 6 * 86400000 ? started.format(date) : `${weekdayShort.format(date)} ${clock.format(date)}`;
}

const windowName = w => {
  // The same display name as limitName in alerts.cjs.
  const name = w.name === "premium requests" ? "AI credits" : String(w.name ?? "Limit");
  return name.charAt(0).toUpperCase() + name.slice(1) + (w.windowMinutes ? " limit" : "");
};

// id names the tool and seat, so each bar keeps one view transition name across redraws. A note from the planner takes
// the place of the pace line, so one bar never shows two paces.
function limitWindow(w, toolName, id, note) {
  const box = el("div", "window");
  const used = w.usedPercent;
  const tone = used >= 90 ? "clay" : used >= 75 ? "amber" : "";
  const row = el("div", "limit-row");
  const label = el("span", null, windowName(w));
  // A reading with calls logged after it names its time, because more was used since.
  const shown = v => w.asOf ? `${Math.round(v)}% at ${when(w.asOf)}` : `${Math.round(v)}% used`;
  const amount = w.unlimited ? "Unlimited" : used == null ? "Not known" : shown(used);
  const name = `limit-${id}-${w.name}`.replace(/[^\w-]/g, "_");
  const figure = el("b", tone ? "c-" + tone : null, amount);
  if (!w.unlimited && used != null) roll(figure, name, used, shown);
  row.append(label, figure);
  const track = fillMeter(el("div", w.asOf ? "track behind" : "track"), w.unlimited ? 0 : used ?? 0, amount, tone);
  const pace = w.unlimited ? null : limitPace.even(w);
  if (pace != null) {
    const mark = el("span", "pace-mark");
    mark.style.left = `${pace}%`;
    mark.setAttribute("aria-hidden", "true");
    track.append(mark);
  }
  track.style.viewTransitionName = name;
  track.setAttribute("aria-label", `${toolName} ${windowName(w).toLowerCase()}`);
  const parts = [];
  if (pace != null) parts.push(`Even pace: ${Math.round(pace)}%.`);
  if (w.used != null && w.entitlement) parts.push(`${count(w.used)} of ${count(w.entitlement)} used.`);
  if (w.resetsAt) parts.push(`Resets ${when(w.resetsAt)}.`);
  if (note) parts.push(note);
  else if (!w.asOf && w.runOutAt && w.resetsAt) parts.push(`At this pace you reach 100% at ${when(w.runOutAt)}, ${span(new Date(w.resetsAt) - new Date(w.runOutAt))} before it resets.`);
  box.append(row, track, el("p", "note", parts.join(" ")));
  return box;
}

function estimateWindow(limit) {
  const box = el("div", "window");
  const start = new Date(limit.start), end = new Date(limit.end);
  const elapsed = (Date.now() - start) / (end - start) * 100;
  const row = el("div", "limit-row");
  row.append(el("span", null, "5 hour window"), el("b", null, `${money(limit.cost)} so far`));
  // A grey bar of time passed, so it never reads as usage: the estimate has no percent.
  const track = fillMeter(el("div", "track time"), elapsed, `${Math.round(Math.min(100, Math.max(0, elapsed)))}% of the window has passed`);
  track.setAttribute("aria-label", "Time passed in the Claude Code window");
  const left = Math.max(0, end - Date.now());
  box.append(row, track, el("p", "note", `Time passed: started ${clock.format(start)}, ends ${clock.format(end)}${left > 0 ? `, ${span(left)} left` : ""}. ${plural(limit.calls ?? 0, "call", "calls")} so far.`));
  return box;
}

// Highest reading of each of the last 14 local days, oldest first, null for days without one.
function dailyPeaks(readings) {
  const today = new Date().setHours(0, 0, 0, 0);
  const peaks = Array(14).fill(null);
  for (const r of readings) {
    const day = 13 - Math.round((today - new Date(r.at).setHours(0, 0, 0, 0)) / 864e5);
    if (day >= 0 && day < 14) peaks[day] = Math.max(peaks[day] ?? 0, Math.min(100, r.usedPercent));
  }
  return peaks;
}

// Drawn with DOM calls so nothing is parsed as markup.
function sparkline(peaks, sourceId, label) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const width = 300, height = 28;
  for (const [k, v] of Object.entries({ viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: "none", class: "spark s-" + sourceId, role: "img", "aria-label": label })) svg.setAttribute(k, v);
  const base = document.createElementNS(ns, "line");
  for (const [k, v] of Object.entries({ x1: 0, x2: width, y1: height - 1, y2: height - 1, class: "base", "vector-effect": "non-scaling-stroke" })) base.setAttribute(k, v);
  const line = document.createElementNS(ns, "polyline");
  line.setAttribute("class", "line");
  line.setAttribute("vector-effect", "non-scaling-stroke");
  line.setAttribute("points", peaks.map((v, i) => v == null ? null : `${(i / 13 * width).toFixed(1)},${(height - 1 - v / 100 * (height - 2)).toFixed(1)}`).filter(Boolean).join(" "));
  svg.append(base, line);
  return svg;
}

const ORIGINS = { statusline: "Statusline", "claude-cache": "Cached by Claude Code", "claude-app": "Claude app", "codex-check": "Codex check", log: "Logs" };
const capital = value => value ? value.charAt(0).toUpperCase() + value.slice(1) : null;
// A seat's tier in words. Claude Code gives a Team or Enterprise seat a tier such as team_standard, and a personal plan
// only as the organization type, such as claude_max.
const tierName = info => (info?.seatTier ?? info?.orgType?.replace(/^claude_/, ""))?.split("_").map(capital).join(" ") || null;

// Short age for a chip: "just now", "2 min ago", "3 h ago", "2 days ago".
function age(iso) {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return minutes < 1 ? "just now" : minutes < 90 ? `${minutes} min ago` : minutes < 2880 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
}

// Where a reading came from and how old it is. It is stale once it is older than its shortest window.
function sourceChip(reading) {
  const at = reading.observedAt ?? reading.at;
  const shortest = Math.min(...(reading.windows ?? []).map(w => w.windowMinutes ?? Infinity));
  const stale = Boolean(at) && Date.now() - Date.parse(at) > shortest * 60000;
  return el("span", stale ? "chip quiet stale" : "chip quiet", [ORIGINS[reading.origin] ?? "Logs", at ? age(at) : null, stale ? "stale" : null].filter(Boolean).join(" · "));
}

// The folder a seat belongs to. A reading without a seat is the default folder's.
const seatHome = (kind, seat) => (state.accounts ?? []).find(a => a.kind === kind && (seat ? a.seats.some(s => s.seat === seat) : a.isDefault));
const homeName = home => home.isDefault ? "Default folder" : home.label;
// Codex reports its plan with each reading. Claude's is the tier of the seat the reading belongs to.
function planLabel(key, limit) {
  const raw = limit?.plan ?? (key === "claude" ? tierName(seatHome("claude", limit?.seat)?.seats[0]) : null);
  if (!raw) return "";
  const clean = { prolite: "Pro Lite" }[String(raw).toLowerCase()] ?? capital(raw);
  return `${clean} plan`;
}

// Folder label, organization and seat tier. Never the email, which only Sources and settings shows.
const seatInfo = (home, info = home.seats[0]) => [info?.orgName, tierName(info)].filter(Boolean).join(" · ");
const homeTitle = (home, info) => {
  const seat = seatInfo(home, info);
  return home.isDefault && seat ? seat : [homeName(home), seat].filter(Boolean).join(" · ");
};
// A tool with no account folders, as Copilot CLI, has one reading for this computer, so it is never another account.
function seatName(kind, seat, showDefaultCodexFolder = false) {
  const home = seatHome(kind, seat);
  if (home) {
    const info = home.seats.find(s => s.seat === seat);
    const name = showDefaultCodexFolder && kind === "codex" && home.isDefault && !info?.orgName ? homeName(home) : homeTitle(home, info);
    return name + (info?.folderOnly ? " · folder log, account unknown" : "");
  }
  return (state.accounts ?? []).some(a => a.kind === kind) ? "Another account" : "This computer";
}

const behind = (reading, w) => reading.usedSince ? { ...w, asOf: reading.observedAt ?? reading.at } : w;

// prefix keeps another view's copy of a bar apart for view transitions. notes holds a note per window name.
function seatRow(kind, reading, toolName, prefix = "", notes = null, name = seatName(kind, reading.seat)) {
  const row = el("div", "seat");
  const tag = el("span", "tag");
  tag.append(name, sourceChip(reading));
  const grid = el("div", "windows");
  grid.append(...reading.windows.filter(w => w.usedPercent != null || w.unlimited)
    .map(w => limitWindow(behind(reading, w), `${toolName} ${name}`, `${prefix}${kind}-${reading.seat ?? "default"}`, notes?.[w.name])));
  row.append(tag, grid);
  if (reading.usedSince) row.append(el("p", "note", "Snapshot reading. More was used since, so current usage is higher."));
  return row;
}

function renderServerLimits() {
  const rows = limitTools().flatMap(([key, sourceId, toolName]) => (state.serverLimits?.[key] ?? []).map(reading => {
    const name = `${toolName} on ${reading.label}`;
    const row = el("div", "limit");
    const head = el("div", "limit-head");
    const tag = el("span", "tag");
    tag.append(swatch(sourceId), logo(sourceId, toolName), el("span", "server-limit-name", name), sourceChip(reading));
    head.append(tag);
    const grid = el("div", "windows");
    grid.append(...reading.windows.map(window => limitWindow(window, name, `server-${key}-${reading.server}`)));
    row.append(head, grid);
    return row;
  }));
  if (!rows.length) return;
  get("limits").hidden = false;
  get("limit-list").append(...rows);
}

function renderLimits() {
  const limits = state.limits ?? {};
  const present = limitTools().filter(([key]) => limits[key] || state.staleLimits?.[key]?.length);
  const { closest, closestRunOut, earliest, current, total } = limitHeadline.summarize(state);
  get("limits").hidden = !present.length && !total;
  get("limit-headline").hidden = !total;
  const coverage = total === 1 ? `${count(current)} of 1 account has a current limit reading`
    : `${count(current)} of ${count(total)} accounts have a current limit reading`;
  let headline = coverage;
  if (closest) {
    const label = ({ kind, reading, isDefault }) => {
      const source = state.limitSources[kind], name = TOOL_NAMES[source] ?? source;
      if (reading.server != null) return `${name} on ${reading.label ?? reading.server}`;
      const defaultFolder = kind === "codex" && isDefault && reading.seat && !seatHome(kind, reading.seat)?.isDefault;
      return `${name} (${defaultFolder ? "Default folder" : seatName(kind, reading.seat, true)})`;
    };
    const { window, snapshot, elapsed, resetsAt } = closest;
    const limitName = w => windowName(w).replace(/^[A-Z](?=[a-z])/, letter => letter.toLowerCase());
    const last = snapshot ? " at last reading" : "";
    const reset = resetsAt ? `with a reset ${when(resetsAt)}` : "with reset time unavailable";
    let forecast = "and no reliable run-out estimate";
    if (!snapshot && window.usedPercent >= 100) forecast = "and is at the limit";
    else if (elapsed) forecast = "and is likely at the limit";
    else if (closestRunOut) forecast = `and is projected to hit its ${limitName(closestRunOut.window)} ${when(closestRunOut.runOutAt)}`;
    else if (!snapshot && window.usedPercent === 0) forecast = "and no usage recorded yet";
    const first = earliest ? `, while the earliest projected run-out is for ${label(earliest)} ${when(earliest.runOutAt)}` : "";
    headline = `Closest known is ${label(closest)} at ${Math.round(window.usedPercent)}% of its ${limitName(window)} used${last}, ${reset} ${forecast}${first} (${coverage})`;
  }
  text("limit-headline", total ? `${headline}.` : "");
  get("limit-list").replaceChildren(...present.map(([key, sourceId, toolName]) => {
    const limit = limits[key] ?? { kind: "none", windows: [] };
    const seats = limit.bySeat ?? [];
    // Show account rows when a reading belongs to another folder or multiple folders exist.
    const homes = (state.accounts ?? []).filter(account => account.kind === key);
    const readHomes = homes.filter(account => account.isDefault || account.added !== false);
    const perSeat = seats.length > 1 || (seats.length > 0 && (limit.kind !== "actual" || homes.length > 1));
    const item = el("div", "limit");
    const head = el("div", "limit-head");
    const tag = el("span", "tag");
    const actual = limit.kind !== "estimate";
    let statusLabel = "Live";
    if (limit.kind === "none" && !seats.length) statusLabel = "Stale";
    else if (!actual) statusLabel = "Estimated";
    else if (limit.usedSince) statusLabel = "Snapshot";
    tag.append(swatch(sourceId), logo(sourceId, toolName), toolName, el("span", actual ? "chip" : "chip off", statusLabel));
    if (limit.kind === "actual" && !perSeat) tag.append(sourceChip(limit));
    if (state.providerStatus?.[key] === true) tag.append(el("span", "chip stop", "Service incident"));
    head.append(tag, el("span", "note", planLabel(key, limit)));
    item.append(head);

    const readingList = seats.length ? seats : [];
    if (!seats.length && limit.kind === "actual") readingList.push(limit);
    const tightest = limitPace.tightest(readingList);
    let summary = "Tightest known: no limit reading.";
    if (tightest) {
      const { reading, window } = tightest;
      const snapshot = reading.usedSince || window.projectedRunOutPassed ? " at last reading" : "";
      const name = windowName(window).replace(/^[A-Z](?=[a-z])/, letter => letter.toLowerCase());
      let forecast = "Run-out time unavailable.";
      if (window.projectedRunOutPassed) forecast = "Likely at the limit.";
      else if (!reading.usedSince && window.runOutAt) forecast = `Runs out ${when(window.runOutAt)}.`;
      summary = `Tightest known: ${seatName(key, reading.seat, true)}, ${name}, ${Math.round(window.usedPercent)}% of limit used${snapshot}. ${forecast}`;
    }
    item.append(el("p", "note", summary));
    const missingReading = readHomes.some(home => home.seats.length
      ? home.seats.some(seat => !readingList.some(reading => reading.seat === seat.seat
        || (!reading.seat && home.isDefault && home.seats.length === 1)))
      : !readingList.some(reading => seatHome(key, reading.seat) === home));
    if (missingReading) item.append(el("p", "note", "Some accounts have no current limit reading."));
    const usage = state.providerUsage?.[sourceId];
    const shownRange = state.range ?? range;
    const period = shownRange === 1 ? "today" : `last ${shownRange} days`;
    const tokens = usage?.tokens == null ? "unavailable" : count(usage.tokens);
    const cost = usage?.cost == null ? (usage?.unpriced && usage.tokens != null ? "No price" : "unavailable") : money(usage.cost);
    const missingPrices = usage?.tokens != null && usage.unpriced ? ` · ${plural(usage.unpriced, "call has", "calls have")} no price` : "";
    const provider = Object.entries(state.planSources ?? {}).find(([, source]) => source === sourceId)?.[0];
    const planAccounts = (state.planAccounts ?? []).filter(account => account.provider === provider);
    const defaultPrice = provider ? state.plans?.[provider]?.monthly ?? null : null;
    const hasCustom = planAccounts.some(account => account.monthly != null);
    const isDefaultRow = account => !account.seat && (!account.key || account.key === `${provider}:default`);
    const hasUnattributed = planAccounts.some(account => !account.seat && !isDefaultRow(account));
    const knownSeats = new Set([...readHomes.flatMap(home => home.seats.map(seat => seat.seat)), ...readingList.map(reading => reading.seat)].filter(Boolean));
    let monthly = null;
    if (provider && (defaultPrice != null || hasCustom) && !hasUnattributed) {
      if (!hasCustom) monthly = defaultPrice;
      else if (planAccounts.length === 1 && isDefaultRow(planAccounts[0])) monthly = planAccounts[0].monthly ?? defaultPrice;
      else {
        const seatRows = new Map();
        for (const account of planAccounts) if (account.seat && !seatRows.has(account.seat)) seatRows.set(account.seat, account);
        const mapped = knownSeats.size > 0
          && [...knownSeats].every(seat => seatRows.has(seat))
          && planAccounts.every(account => account.seat && knownSeats.has(account.seat));
        if (mapped) monthly = limitPace.monthly(defaultPrice, [...seatRows.values()]);
      }
    }
    const planSpend = monthly != null ? money(monthly) + "/month"
      : defaultPrice == null && !hasCustom ? "not set" : "account prices incomplete";
    item.append(el("p", "note", `Logged tokens (${period}): ${tokens} · Cost (${period}): ${cost}${missingPrices} · Plan spend: ${planSpend}.`));
    item.append(el("p", "note", "Some sources record unreported cache counts as zero, so cost is an estimate."));

    // With a row per seat the default account's reading is one of them, so only an estimate shows on its own.
    if (!perSeat || limit.kind === "estimate") {
      const windows = (limit.windows ?? []).filter(w => w.usedPercent != null || w.unlimited);
      const grid = el("div", "windows");
      if (windows.length) grid.append(...windows.map(w => limitWindow(behind(limit, w), toolName, key)));
      else if (limit.start && limit.end) grid.append(estimateWindow(limit));
      item.append(grid);
      if (actual && limit.usedSince) item.append(el("p", "note", "Snapshot reading. More was used since, so current usage is higher."));
    }
    if (!actual) {
      const why = el("p", "note", `${toolName} does not write its limits to its logs, so this is estimated from your activity. `);
      const link = el("a", null, key === "claude" ? "Show real Claude limits" : "See Sources and settings");
      link.href = "#settings";
      why.append(link, key === "claude" ? " in Sources and settings." : "");
      item.append(why);
    }
    // An old reading sits in its own seat's row. A seatless one is the default folder's, as in missingReading.
    const sameSeat = (a, b) => a === b || (!a || !b) && Boolean(seatHome(key, a ?? b)?.isDefault);
    const staleNote = reading => `${reading.windows.map(name => windowName({ name }).replace(/^[A-Z](?=[a-z])/, letter => letter.toLowerCase())).join(" and ")} ${reading.windows.length > 1 ? "limits have" : "limit has"} reset since the last reading ${age(reading.observedAt)}.`;
    const sentence = text => text[0].toUpperCase() + text.slice(1);
    let stale = state.staleLimits?.[key] ?? [];
    if (perSeat) item.append(...seats.map(reading => {
      const row = seatRow(key, reading, toolName, "", null, seatName(key, reading.seat, true));
      row.append(...stale.filter(old => sameSeat(old.seat, reading.seat)).map(old => el("p", "note", sentence(staleNote(old)))));
      return row;
    }));
    if (perSeat) stale = stale.filter(old => !seats.some(reading => sameSeat(old.seat, reading.seat)));
    for (const reading of stale) item.append(el("p", "note", `${seatName(key, reading.seat)}: ${staleNote(reading)}`));

    const peaks = dailyPeaks((state.limitHistory?.[key] ?? []).filter(p => p.name === limit.name && p.usedPercent != null));
    if (limit.kind !== "none" && peaks.filter(v => v != null).length > 1) {
      const peak = Math.max(...peaks.filter(v => v != null));
      const label = `${windowName(limit)}, highest reading each day for the last 14 days. Highest ${Math.round(peak)}%.`;
      const row = el("div", "history");
      row.append(el("span", "note", "Daily peak, 14 days"), sparkline(peaks, sourceId, label), el("span", "note", `top ${Math.round(peak)}%`));
      item.append(row);
    }
    return item;
  }));
  renderWindowUse();
  renderSwitch();
}

// The tools the switch card resumes in another folder: kind, source id and name. Gemini CLI has no limit reading.
const SWITCH_TOOLS = [["claude", "claude-code", "Claude Code"], ["codex", "codex", "Codex"], ["gemini", "gemini", "Gemini CLI"]];
const SESSION_SOURCES = Object.fromEntries(SWITCH_TOOLS.map(([kind, source]) => [kind, source]));
let switchTo = null;
// The folder the person leaves, picked only when a tool has three or more. Until then it is the busiest one.
let switchFrom = null;
let switchAsk = null;
let switchNow = null;
let switchCopied = "";
// Opened by the person while no seat is near a limit. An urgent offer is always open.
let switchOpen = false;
// The handoff strip: open (dashed), picked (drawn), done (the copy went through) or fail.
let switchFlow = "open";

const seatUse = reading => Math.max(0, ...reading.windows.map(w => w.usedPercent ?? 0));
// A folder's highest use across the readings of its seat, or null without one. A seatless reading is the default folder's.
function homeUse(kind, home) {
  const mine = (state.limits?.[kind]?.bySeat ?? []).filter(r => r.seat ? home.seats.some(s => s.seat === r.seat) : home.isDefault);
  return mine.length ? Math.max(...mine.map(seatUse)) : null;
}

// One offer per tool with two or more found folders, busiest first, so switching is always within reach. Each starts
// from its seat with the highest usage, or from the folder the person picked when the tool has three or more, and is
// urgent once that seat is at or above the first alert mark. Targets come with their own use, the most room first:
// below the mark from the lowest, then no reading, then at or above the mark. A folder signed in to the same login as
// the one being left is no target, as its limits are the same. A tool with no other target is left out unless every
// tool is in that case, so the card can still say why.
function switchOffers() {
  const first = Math.min(...thresholdsOf());
  const offers = [];
  for (const [kind, , toolName] of SWITCH_TOOLS) {
    // A folder added by hand outside the usual names is read, but main refuses it as a switch target.
    const homes = (state.accounts ?? []).filter(a => a.kind === kind && a.found).map(home => ({ ...home, used: homeUse(kind, home) }));
    if (homes.length < 2) continue;
    const top = (state.limits?.[kind]?.bySeat ?? []).reduce((best, r) => !best || seatUse(r) > seatUse(best) ? r : best, null);
    // With no reading yet the default folder stands in, so the card still opens. Without a default folder, as when
    // every folder has a name of its own, the first one found does.
    const reading = top ?? { seat: null, windows: [] };
    const used = top ? seatUse(top) : null;
    const from = (homes.length > 2 ? homes.find(home => home.id === switchFrom) : null)
      ?? seatHome(kind, reading.seat) ?? (top ? undefined : homes[0]);
    const rank = home => home.used === null ? 1 : home.used < first ? 0 : 2;
    const targets = homes.filter(home => home.id !== from?.id && !(from?.login && home.login === from.login)).sort((a, b) => rank(a) - rank(b) || (a.used ?? 0) - (b.used ?? 0));
    offers.push({ kind, toolName, reading, used, from, homes, targets, urgent: used !== null && used >= first, full: targets.every(home => rank(home) === 2), first,
      limited: Object.hasOwn(state.limitSources ?? {}, kind) });
  }
  const usable = offers.filter(offer => offer.targets.length);
  return (usable.length ? usable : offers).sort((a, b) => (b.used ?? -1) - (a.used ?? -1));
}

// The home folder is the one that holds the default Claude or Codex folder. A folder named by an environment variable
// is a default too, but it can sit anywhere. Without a default folder, another account's folder found in home, as
// ~/.claude-work, names it, since only home is searched for those.
function homeFolder() {
  const accounts = state.accounts ?? [];
  const dir = (accounts.find(home => home.isDefault && /[\\/]\.(claude|codex)$/.test(home.dir))
    ?? accounts.find(home => home.found && !home.isDefault && /[\\/]\.(claude|codex)-[^\\/]+$/.test(home.dir)))?.dir;
  return dir ? dir.slice(0, Math.max(dir.lastIndexOf("/"), dir.lastIndexOf("\\"))) : null;
}

// Paths in prose start at ~. A resolved path can carry macOS's /private prefix for /var and /tmp, so that goes too.
function tilde(value) {
  const home = homeFolder();
  if (!home || value == null) return value;
  const escaped = home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return String(value).replace(new RegExp("(?:/private)?" + escaped + "(?=[\\\\/\\s.,']|$)", "g"), "~");
}

// The main process names the tool by its id in errors, so the card says its name instead.
const switchProse = (message, toolName) => tilde(String(message).replace(/\b(claude|codex|gemini) session\b/g, `${toolName} session`).replace(/ under /g, " in "));

// A POSIX shell expands ~ right after = in an assignment. PowerShell keeps it literal, so its line keeps the full path.
function shortCommand(command) {
  const home = homeFolder();
  return home && !home.includes("'") ? command.replace(`='${home}/`, "=~/'").replace(`='${home}' `, "=~ ") : command;
}

function renderSwitch() {
  const offers = switchOffers();
  get("switch").hidden = !offers.length;
  if (!offers.length) return;
  // The folder picked decides the tool, so every tool with two folders stays reachable from one card.
  // A target picked as the folder to leave keeps its tool's offer.
  const offer = offers.find(o => [o.from, ...o.targets].some(home => home?.id === switchTo)) ?? offers[0];
  const { kind, toolName, reading, used, from, targets } = offer;
  // Until the person picks one, the folder with the most room is picked.
  const to = targets.find(home => home.id === switchTo) ?? targets[0];
  // Every other folder has the same login as the one being left, so a switch would not give more room.
  if (!to) {
    for (const id of ["switch-open", "switch-leave", "switch-pick", "switch-more"]) get(id).hidden = true;
    text("switch-title", "Continue in another folder");
    text("switch-why", `The other ${toolName} ${offer.homes.length > 2 ? "folders use" : "folder uses"} the same account, so switching will not give more room.`);
    return;
  }
  const urgent = offers[0].urgent;
  // The steps never fold away under the person's focus, as when a limit resets while they read the command.
  if (!urgent && [get("switch-leave"), get("switch-pick"), get("switch-more")].some(node => node.contains(document.activeElement))) switchOpen = true;
  const open = urgent || switchOpen;
  const toggle = get("switch-open");
  toggle.hidden = urgent;
  toggle.setAttribute("aria-expanded", String(open));
  toggle.textContent = open ? "Hide the steps" : "Show the steps";
  get("switch-pick").hidden = get("switch-more").hidden = !open;
  // Only a tool with three or more folders asks which one to leave. With two the other one is the only target.
  const many = offer.homes.length > 2;
  get("switch-leave").hidden = !open || !many;
  text("switch-to-name", many ? "To" : "Folder");
  const seat = seatName(kind, reading.seat);
  const carry = offer.full ? `All other ${toolName} folders are at or above ${offer.first}% too.`
    : "Continue in another account folder. Usage Harbor only copies on your click.";
  const folder = home => home.isDefault ? "the default folder" : home.label;
  text("switch-title", urgent ? `Switch to ${folder(to)}` : "Continue in another folder");
  text("switch-copy", to ? `Copy to ${folder(to)}` : "Copy session");
  text("switch-why", offer.urgent ? `${toolName} on ${seat} is at ${Math.round(used)}% of its limit. ${carry}`
    : !offer.limited ? `No limit data for ${toolName}. ${carry}`
    : used === null ? `No limit reading yet for ${toolName}. ${carry}`
    : `${toolName} on ${seat} is at ${Math.round(used)}% of its limit. ${carry}`);
  const option = (home, o) => {
    const room = home.used !== null ? `${Math.round(home.used)}% used` : o.limited ? "no reading yet" : "no limit reading";
    const item = el("option", null, `${homeTitle(home)} · ${room}`);
    item.value = home.id;
    return item;
  };
  const leave = get("switch-from");
  if (many && (document.activeElement !== leave || leave.value !== from?.id)) {
    leave.replaceChildren(...offer.homes.map(home => option(home, offer)));
    leave.value = from?.id ?? "";
  }
  const select = get("switch-to");
  // The options stay as they are under the person's focus, unless the folder they show is no longer the one the
  // command below goes to.
  if (document.activeElement !== select || select.value !== to.id) {
    // With more than one tool the folders are grouped under the tool's name.
    select.replaceChildren(...offers.length < 2 ? targets.map(home => option(home, offer)) : offers.map(o => {
      const group = el("optgroup");
      group.label = o.toolName;
      group.append(...o.targets.map(home => option(home, o)));
      return group;
    }));
    select.value = to.id;
  }
  for (const radio of document.querySelectorAll("[name=switch-shell]")) radio.checked = radio.value === shell;
  // The strip's nodes carry the tool's mark and the same seat and folder names as the card, never an email.
  const node = (id, home, info) => {
    const [mark, label] = get(id).children;
    mark.replaceWith(logo(SESSION_SOURCES[kind], toolName));
    const head = home ? (home.isDefault && info?.orgName ? info.orgName : homeName(home)) : "Another account";
    const sub = home ? (home.isDefault && info?.orgName ? tierName(info) ?? "" : seatInfo(home, info)) : "";
    label.replaceChildren(el("b", null, head), el("span", null, sub));
  };
  node("flow-from", from, from?.seats.find(s => s.seat === reading.seat));
  node("flow-to", to);

  // The session comes from the folder being left, and main looks only in a folder it found on disk.
  if (!from?.found) {
    text("switch-session", "Usage Harbor cannot tell which folder holds this account's sessions, so there is no command to show.");
    get("switch-body").hidden = get("switch-flow").hidden = true;
    return;
  }
  const input = { tool: kind, fromId: from.id, toId: to.id };
  const key = JSON.stringify(input);
  // An import can bring a newer session, so the folder is looked at again then.
  if (switchAsk?.key !== key || switchAsk.at !== state.updatedAt) {
    const last = switchAsk?.key === key ? switchAsk.result : null;
    switchAsk = { key, at: state.updatedAt, result: last };
    const answer = result => {
      if (switchAsk.key !== key) return;
      // Another pair of folders or another session starts the strip and the copy note over.
      if (!last || last.session?.id !== result.session?.id) {
        switchCopied = "";
        if (switchFlow !== "open") switchFlow = "picked";
      }
      switchAsk.result = result;
      renderSwitch();
    };
    harbor.switchCommand(input).then(answer, error => answer({ error: errorText(error) }));
  }
  const result = switchAsk.result;
  const session = result?.session;
  text("switch-session", !result ? "" : result.error ? switchProse(result.error, toolName) : session
    ? `Your latest ${toolName} session in ${folder(from)}${sessionFolder(kind, session.id)}, ${ago(session.at)}.`
    : `No ${toolName} session was found in ${folder(from)}, so there is no command to show.`);
  get("switch-body").hidden = get("switch-flow").hidden = !session;
  if (!session) return;
  get("switch-flow").className = "flow phase-" + switchFlow;
  switchNow = { tool: kind, toolName, fromId: from.id, toId: to.id, sessionId: session.id };
  text("switch-command", shell === "windows" ? result.powershell : shortCommand(result.posix));
  get("switch-cross").hidden = !result.crosses;
  const filteredNotes = (result.notes ?? []).filter(note => !/own copy of the session before the command can resume it/i.test(note));
  get("switch-notes").replaceChildren(...filteredNotes.map(note => el("li", null, switchProse(note, toolName))));
  text("switch-copied", switchCopied);
}

// The project folder of a session the ledger has read, for the card's line. A folder not yet added has none.
function sessionFolder(kind, id) {
  const folder = (state.sessions ?? []).find(s => s.source === SESSION_SOURCES[kind] && s.id === id)?.folder;
  return folder ? `: ${tilde(folder)}` : "";
}

function windowToolInfo(key) {
  if (key === "claude") return ["claude-code", "Claude", "Claude Code"];
  if (key === "codex") return ["codex", "Codex", "Codex"];
  if (key === "copilot") return ["copilot", "Copilot", "Copilot CLI"];
  const label = TOOL_NAMES[key] ?? capital(key) ?? key;
  return [key, label, label];
}

function renderWindowUse() {
  const wToggle = get("window-use-toggle");
  wToggle.setAttribute("aria-expanded", String(windowUseOpen));
  wToggle.textContent = windowUseOpen ? "Hide" : "Show";
  get("window-use-content").hidden = !windowUseOpen;
  const all = state.windowUse ?? {};
  const extraKeys = Object.keys(all).filter(k => k !== "claude" && k !== "codex" && k !== "copilot" && all[k])
    .sort((a, b) => (all[b].cost ?? 0) - (all[a].cost ?? 0));
  const keys = ["claude", "codex", ...(all.copilot ? ["copilot"] : []), ...extraKeys];
  if (!all[windowPick]) windowPick = keys.find(k => all[k]) ?? windowPick;
  const switcher = get("window-switch");
  const keySig = keys.join("\n");
  if (switcher.dataset.keys !== keySig) {
    switcher.dataset.keys = keySig;
    switcher.replaceChildren(...keys.map(key => {
      const [sourceId, shortLabel] = windowToolInfo(key);
      const label = el("label");
      const input = el("input");
      Object.assign(input, { type: "radio", name: "window", value: key });
      label.append(input, logo(sourceId, shortLabel), shortLabel);
      return label;
    }));
  }
  for (const label of switcher.children) {
    const radio = label.children?.[0];
    if (!radio) continue;
    radio.checked = radio.value === windowPick;
    radio.disabled = !all[radio.value];
  }
  const use = all[windowPick];
  get("window-use-empty").hidden = !!use;
  get("window-use-body").hidden = !use;
  const activeCount = keys.filter(k => all[k]).length;
  switcher.hidden = activeCount < 1 && !all.claude && !all.codex;
  if (!use) return text("window-use-note", "The current plan window, call by call");
  const name = String(use.name ?? "").toLowerCase();
  // A weekly window starts and ends on the same weekday, so a window of a day or more names its dates.
  const long = Date.parse(use.end) - Date.parse(use.start) >= 86400000;
  const at = value => (long ? started.format(new Date(value)) : when(value));
  const [, , fullName] = windowToolInfo(windowPick);
  text("window-use-note", `${fullName} ${name ? name + " window" : "window"}, ${at(use.start)} to ${at(use.end)}${use.estimated ? ", estimated from your activity" : ""}`);
  roll(get("window-cost"), "window-cost", use.cost ?? 0, v => `${money(v)} across ${plural(use.calls ?? 0, "call", "calls")}`);

  const ranked = (rows, id, name, sub, mark = () => null, chip = () => null) => {
    const top = Math.max(0, ...rows.map(r => r.cost)) || 1;
    get(id).replaceChildren(...rows.map(r => {
      const item = rankItem(name(r), sub(r), r.cost, [["vital", Math.max(2, r.cost / top * 100)]], mark(r));
      if (noPrice(r)) item.querySelector(".cost").textContent = "No price";
      const tag = chip(r);
      if (tag) item.querySelector(".name").append(tag);
      return item;
    }));
    if (!rows.length) get(id).append(el("li", "note", "Nothing yet."));
  };
  ranked(use.bySession ?? [], "window-sessions", r => r.folder ?? "No folder",
    r => [plural(r.calls ?? 0, "call", "calls"), r.firstCallAt && started.format(new Date(r.firstCallAt))].filter(Boolean).join(" · "),
    undefined, r => r.via && viaChip(r.via));
  ranked(use.byProject ?? [], "window-projects", r => r.name ?? "No folder", () => null);
  ranked(use.byModel ?? [], "window-models", r => r.name ?? "Unknown model", () => null, r => makerLogo(r.name));

  const { main = 0, subagent = 0 } = use.byAgent ?? {};
  const total = main + subagent;
  get("agent-share").hidden = !(subagent > 0);
  if (subagent > 0) {
    const [mainBar, subBar] = get("agent-bar").children;
    mainBar.style.width = (main / total * 100).toFixed(1) + "%";
    subBar.style.width = (subagent / total * 100).toFixed(1) + "%";
    const legend = get("agent-legend");
    const k = cls => { const key = el("span", "key " + cls); key.setAttribute("aria-hidden", "true"); return key; };
    const part = (cls, name, value) => { const item = el("span"); item.append(k(cls), `${name} ${money(value)} (${percent(value / total)})`); return item; };
    legend.replaceChildren(part("main", "Main agent", main), part("sub", "Subagents", subagent));
  }

  const misses = use.cacheMisses ?? [];
  get("misses-empty").hidden = misses.length > 0;
  get("misses-wrap").hidden = !misses.length;
  get("misses").replaceChildren(...misses.map(m => {
    const row = el("tr");
    const where = el("td", "session");
    where.append(el("b", null, m.folder ?? "No folder"));
    where.title = m.folder ?? "";
    // A weekly window spans days, so rows from before today carry their day.
    row.append(el("td", "muted", when(m.at)), where, el("td", null, m.model ?? "Unknown model"),
      el("td", "num", compact(m.input)), el("td", "num muted", percent(m.cachedShare)), el("td", "num strong", money(m.cost)));
    return row;
  }));
}

function renderChart() {
  const buckets = state.series?.buckets ?? [];
  const hourly = state.series?.unit === "hour";
  // A row arrives per source and client, and every relay client is one series, so the legend sums them per tool.
  const totals = {};
  for (const t of state.tools ?? []) {
    const sum = totals[t.id.startsWith("relay:") ? "relay" : t.id] ??= { cost: 0, calls: 0, unpriced: 0 };
    sum.cost += t.cost ?? 0;
    sum.calls += t.calls ?? 0;
    sum.unpriced += t.unpriced ?? 0;
  }
  get("legend").replaceChildren(...TOOL_IDS.filter(id => totals[id]?.cost > 0 || totals[id]?.calls > 0).map(id => {
    const item = el("li");
    item.append(swatch(id), logo(id, TOOL_NAMES[id]), TOOL_NAMES[id], el("b", null, costText(totals[id])));
    return item;
  }));
  text("daily-title", hourly ? "Today, hour by hour" : "Every day, by tool");
  // Usage copied from servers is part of every number here, so one line says how much came from each.
  const remote = (state.servers ?? []).filter(server => server.calls > 0);
  get("remote-note").hidden = !remote.length;
  text("remote-note", remote.length ? "From servers: " + remote.map(server => `${server.label} ${money(server.cost)} (${plural(server.calls, "call", "calls")})`).join(", ") : "");
  const max = Math.max(0, ...buckets.map(b => b.total || 0));
  const empty = !max;
  get("chart").hidden = empty;
  get("chart-readout").hidden = empty;
  get("axis").hidden = empty;
  get("chart-empty").hidden = !empty;
  // Calls decide whether anything was used, so calls with no price yet say so instead of "Nothing was used". A call
  // on a no-cost model has its price, so only the unpriced count says a price is missing.
  const calls = buckets.reduce((sum, b) => sum + (b.calls ?? 0), 0);
  const unpriced = state.totals?.unpriced ?? 0;
  text("chart-empty", !calls ? "Nothing was used in this range. Pick a longer range or come back after your next session."
    : unpriced ? `${plural(unpriced, "call", "calls")} in this range ${unpriced === 1 ? "has" : "have"} no price yet, so there is no cost to chart. By model names each model without a price.`
    : `${plural(calls, "call", "calls")} in this range cost nothing, so there is no cost to chart.`);
  if (empty) return;

  const height = 184;
  const px = value => value > 0 ? Math.max(2, Math.round(value / max * height)) + "px" : null;
  const dense = buckets.length > 31;
  get("bars").classList.toggle("dense", dense);
  get("axis").classList.toggle("dense", dense);
  get("bars").replaceChildren(...buckets.map(bucket => {
    const bar = el("div", "bar");
    bar.dataset.label = [bucketLabel(bucket), money(bucket.total),
      ...TOOL_IDS.filter(id => bucket.bySource?.[id] > 0).map(id => `${TOOL_NAMES[id]} ${money(bucket.bySource[id])}`)].join(" · ");
    for (const id of TOOL_IDS) {
      const h = px(bucket.bySource?.[id]);
      if (!h) continue;
      const piece = el("i", tone(id));
      piece.style.height = h;
      bar.append(piece);
    }
    return bar;
  }));
  settle(get("chart"));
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
    + `Highest ${money(peak.total)} at ${bucketLabel(peak)}.${showAverage ? ` 7 day average ${money(average)}.` : ""} Use the arrow keys to read each ${hourly ? "hour" : "day"}.`);
}

function rankItem(name, sub, cost, meterParts, mark) {
  const item = el("li");
  const label = el("span", "name");
  if (mark) label.append(mark);
  const title = el("span", null, name);
  title.title = name;
  label.append(title);
  if (sub) label.append(el("span", "sub", sub));
  item.append(label, el("span", "cost", money(cost)));
  if (meterParts?.length) {
    const bar = el("span", "meter");
    bar.setAttribute("aria-hidden", "true");
    for (const [className, width] of meterParts) {
      const part = el("i", className);
      part.style.width = Math.max(0, width).toFixed(1) + "%";
      bar.append(part);
    }
    item.append(bar);
  }
  return item;
}

// The top rows of a long list, with a button under it that shows the rest in place.
function shownRows(id, rows, limit, noun) {
  const button = get(id + "-more");
  const open = expanded.has(id);
  button.hidden = rows.length <= limit + 1;
  button.setAttribute("aria-expanded", String(open));
  button.textContent = open ? "Show fewer" : `Show all ${count(rows.length)} ${noun}`;
  return button.hidden || open ? rows : rows.slice(0, limit);
}

function renderModels() {
  // A model with calls but no price stays listed, marked No price, so the person can see which one to price.
  const models = (state.models ?? []).filter(m => m.cost > 0 || m.unpriced > 0);
  const priced = models.filter(m => m.cost > 0).length;
  const vital = models.filter(m => m.vital).length;
  text("vital-note", priced ? `${count(vital)} of ${plural(priced, "model makes", "models make")} up 80% of the cost`
    : models.length ? "No model here has a price yet." : "Models appear here after their first call.");
  const top = Math.max(...models.map(m => m.cost), 0) || 1;
  get("models").replaceChildren(...shownRows("models", models, 6, "models").map(m => {
    const width = Math.max(2, m.cost / top * 100);
    // A model with some calls priced still says how many have no price, before the tool names that can run long.
    const some = m.cost > 0 && m.unpriced > 0 ? `${plural(m.unpriced, "call has", "calls have")} no price · ` : "";
    const item = rankItem(m.name, some + (m.tools ?? []).join(", "), m.cost, [[m.vital ? "vital" : "minor", width]], makerLogo(m.name));
    if (m.vital) item.querySelector(".name").append(el("span", "sr", "Part of the top 80%"));
    if (!(m.cost > 0)) item.querySelector(".cost").textContent = "No price";
    return item;
  }));
}

function renderProjects() {
  const pareto = state.insights?.pareto?.projects;
  text("projects-note", pareto && pareto.totalCount > 1
    ? `${count(pareto.topCount)} of ${count(pareto.totalCount)} projects drive ${percent(pareto.topShare)} of spend · Gini ${pareto.gini.toFixed(2)}`
    : "The folder each session ran in");
  const projects = (state.projects ?? []).filter(p => p.cost > 0);
  const top = Math.max(...projects.map(p => p.cost), 0) || 1;
  get("projects").replaceChildren(...shownRows("projects", projects, 5, "folders").map(p => {
    const item = rankItem(p.name ?? "No folder", plural(p.sessions ?? 0, "session", "sessions"), p.cost,
      TOOL_IDS.map(id => [tone(id), (p.bySource?.[id] ?? 0) / top * 100]).filter(([, w]) => w > 0));
    // The name becomes a button that opens the project's plan, keyed so focus finds it again after a redraw.
    const label = item.querySelector(".name");
    const open = el("button", "name row-link");
    open.type = "button";
    open.dataset.key = "project:" + p.name;
    open.append(...label.childNodes);
    open.addEventListener("click", () => showProject(p.name));
    label.replaceWith(open);
    return item;
  }));
  if (!projects.length) get("projects").append(el("li", "note", "Projects appear here after their first priced session."));
}

// The planner's cards in the order main.cjs builds them. A card with nothing to say yet is left out there, so it is named here.
const PLAN_CARDS = [["headroom", "Plan headroom"], ["runway", "Runway"], ["model-mix", "Model mix"], ["handoff", "Subagent handoff"],
  ["cache-waste", "Cache waste"]];

function planCard(title, lines, tone, chip) {
  const card = el("section", "plan-card" + (tone === "amber" ? " amber" : ""));
  const head = el("h3", null, title);
  if (chip) head.append(chip);
  card.append(head, ...(lines?.length ? lines.map(line => el("p", null, line)) : [el("p", "note", "Nothing to say yet. It needs more use in this project.")]));
  return card;
}

// The plan is worked out when the sheet opens, never on refresh, because it reads 30 days of calls.
async function showProject(name) {
  text("sheet-kicker", "Project");
  text("sheet-title", name);
  const wait = el("p", "note", "Reading this project's last 30 days.");
  get("sheet-body").replaceChildren(wait);
  openSheet(get("sheet"), get("sheet-title"));
  try {
    const plan = await harbor.projectPlan(name);
    // Another sheet may have replaced this one while the plan was read.
    if (!wait.isConnected) return;
    const cards = new Map((plan.cards ?? []).map(card => [card.id, card]));
    const pick = plan.pick;
    const renderCard = ([id, title]) => {
      if (cards.has(id)) return planCard(cards.get(id).title ?? title, cards.get(id).lines, cards.get(id).tone);
      if (id === "model-mix" && plan.models?.length) {
        const lines = plan.models.map(m => noPrice(m)
          ? `${m.model}: No price (${plural(m.calls, "call", "calls")})`
          : `${m.model}: ${money(m.cost)} (${percent(m.share)} across ${plural(m.calls, "call", "calls")})`);
        lines.push("Savings comparisons appear once a tool runs two or more models with enough volume here.");
        return planCard(title, lines);
      }
      if (id === "handoff" && plan.subagentSummary?.subagentCost > 0) {
        const { mainCost = 0, subagentCost = 0 } = plan.subagentSummary;
        return planCard(title, [
          `Main agent ${money(mainCost)} · Subagents ${money(subagentCost)} over the last 30 days.`,
          "Full handoff timing guidance needs at least 5 sessions with 30+ main calls.",
        ]);
      }
      return planCard(title, []);
    };
    const rows = plan.branches ?? [];
    const branches = planCard("Branch costs, last 30 days", []);
    branches.className = "branch-cost-card";
    const list = el("div");
    const more = el("button", "show-all");
    more.type = "button";
    let open = false;
    const renderBranches = () => {
      let shown = rows;
      if (!open && rows.length > 6) {
        const other = rows.slice(6).reduce((sum, row) => ({ branch: "Other", grouped: true,
          cost: row.cost == null ? sum.cost : (sum.cost ?? 0) + row.cost, unpriced: sum.unpriced + row.unpriced }),
        { branch: "Other", grouped: true, cost: null, unpriced: 0 });
        shown = [...rows.slice(0, 6), other];
      }
      list.replaceChildren(...(shown.length ? shown.map(branch => {
        const cost = branch.cost == null ? "Price unavailable" : money(branch.cost);
        const missing = branch.unpriced && branch.cost != null ? ` · ${plural(branch.unpriced, "call has", "calls have")} no price` : "";
        return el("p", null, `${branch.grouped ? "Other branches (grouped)" : branch.branch || "No branch"}: ${cost}${missing}`);
      }) : [el("p", "note", "Nothing to say yet. It needs more use in this project.")]));
      more.setAttribute("aria-expanded", String(open));
      more.textContent = open ? "Show fewer" : `Show all ${count(rows.length)} branches`;
    };
    more.addEventListener("click", () => { open = !open; renderBranches(); });
    renderBranches();
    branches.replaceChildren(branches.children[0], list, ...(rows.length > 6 ? [more] : []));
    get("sheet-body").replaceChildren(
      ...(pick ? [planCard("", pick.lines, pick.tone, el("span", pick.tone === "quiet" ? "chip off" : "chip", pick.title ?? "Suggested"))] : []),
      branches, ...PLAN_CARDS.map(renderCard));
  } catch (error) {
    if (wait.isConnected) get("sheet-body").replaceChildren(el("p", "error", errorText(error)));
  }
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
    // A weekday pattern needs two full weeks, or one quiet weekend would read as a habit.
    const weeks = (insights.historyDays ?? 0) > 14;
    text("rhythm-note", `That stretch carries ${percent(busiest.share)} of spend. ` + (!weeks ? "Weekday patterns show after two full weeks."
      : share < 0.1 ? "Weekends are quiet." : `Weekends carry ${percent(share)}.`));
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
  renderTools(sessions);

  const days = state.calendar ?? [];
  const max = Math.max(0, ...days.map(d => d.cost));
  const cells = [];
  if (days.length) for (let i = (localDay(days[0].day).getDay() + 6) % 7; i > 0; i--) cells.push(el("span", "pad"));
  for (const day of days) {
    const cell = el("span", level(day.cost, max));
    cell.dataset.label = `${dayShort.format(localDay(day.day))} · ${money(day.cost)}`;
    cells.push(cell);
  }
  get("calendar").replaceChildren(...cells);
  settle(get("calendar"));
  const active = days.filter(d => d.cost > 0);
  get("calendar").setAttribute("aria-label", `Daily spend over the last 26 weeks. ${money(active.reduce((s, d) => s + d.cost, 0))} across ${plural(active.length, "active day", "active days")}. Use the arrow keys to read each day.`);
  const { longestStreak, biggestDay } = state.insights ?? {};
  // Calls decide whether anything was used, so days with calls but no price yet are not called empty. A call on a
  // no-cost model has its price, so only the unpriced count says one is missing.
  const used = days.filter(d => d.calls > 0).length;
  const unpriced = days.some(d => d.unpriced > 0);
  text("calendar-note", active.length
    ? `Longest streak: ${plural(longestStreak ?? 0, "day", "days in a row")}.` + (biggestDay ? ` Biggest day: ${money(biggestDay.cost)} on ${dayMonth.format(localDay(biggestDay.day))}.` : "")
    : !used ? "No usage in the last six months yet."
    : unpriced ? `Calls on ${plural(used, "day", "days")}, with no price yet, so the calendar has no cost to shade.`
    : `Calls on ${plural(used, "day", "days")} cost nothing, so the calendar has no cost to shade.`);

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
      cell.dataset.label = `${name} ${hourLabel(h)} · ${percent(value)} of spend`;
      row.append(cell);
    });
    return row;
  });
  const axis = el("div", "hours");
  axis.setAttribute("aria-hidden", "true");
  axis.append(el("span"), ...[0, 6, 12, 18].map(h => el("span", null, hourLabel(h))));
  get("rhythm").replaceChildren(...rows, axis);
  settle(get("rhythm"));
  get("rhythm").setAttribute("aria-label", `Share of spend by weekday and hour. ${best ? `The busiest hour is ${best}.` : "No usage yet."} Use the arrow keys to read each hour.`);

  renderSessions();
}

function renderSessions() {
  const query = get("session-search").value.trim().toLowerCase();
  const all = state.sessions ?? [];
  renderApps(all);
  const rows = all.filter(s => (!tool || s.source === tool) && (!app || s.via === app)
    && (!query || [s.folder, s.branch, s.model].some(v => v && v.toLowerCase().includes(query))));
  get("sessions").replaceChildren(...rows.slice(0, shown).map(s => {
    const row = el("tr");
    const where = el("td", "session");
    const open = el("button", "row-link");
    open.type = "button";
    open.dataset.key = s.source + ":" + s.id;
    open.append(el("b", null, s.folder ?? "No folder"), ...(s.branch ? [el("span", "muted", ` · ${s.branch}`)] : []));
    open.addEventListener("click", () => showSession(s));
    where.append(open);
    const who = el("td");
    const label = el("span", "tool");
    const name = s.tool ?? TOOL_NAMES[s.source] ?? s.source;
    label.append(logo(s.source, name), name);
    if (s.via) label.append(viaChip(s.via));
    who.append(label);
    if (s.account) who.append(el("span", "sub", s.account));
    const tokens = el("td", "num", compact((s.input ?? 0) + (s.output ?? 0)));
    if (s.input > 0) tokens.append(el("span", "sub", `${percent((s.cached ?? 0) / s.input)} cached`));
    const fill = s.contextFill;
    const context = el("td", "num", fill ? percent(fill.share) : "unknown");
    if (fill) context.title = fill.model + " · " + number.format(fill.tokens) + "-token documented window";
    row.append(where, who, el("td", null, s.model ?? "Unknown model"),
      el("td", "muted", started.format(new Date(s.startedAt))),
      el("td", "muted", s.endedAt ? duration(new Date(s.endedAt) - new Date(s.startedAt)) : ""),
      tokens, context, el("td", "num strong", costText(s)));
    return row;
  }));
  const empty = get("sessions-empty");
  empty.hidden = rows.length > 0;
  empty.textContent = all.length ? "No sessions match. Try another tool, another app or a shorter search." : "No sessions in this range yet.";
  get("more-sessions").hidden = rows.length <= shown;
  text("more-sessions", `Show ${Math.min(50, rows.length - shown)} more`);
}

// All tools plus each tool with a session in range, and the one picked so a filter never vanishes under the person.
// Rebuilt only when that set changes, so focus stays on its chip.
function renderTools(sessions) {
  const values = TOOL_IDS.filter(id => id === tool || sessions.some(s => s.source === id));
  const chips = get("tool-chips");
  const key = values.map(id => id + "=" + TOOL_NAMES[id]).join("\n");
  if (chips.dataset.values !== key) {
    chips.dataset.values = key;
    chips.replaceChildren(...["", ...values].map(value => {
      const chip = el("button", null, value ? TOOL_NAMES[value] : "All tools");
      chip.type = "button";
      chip.dataset.tool = value;
      return chip;
    }));
  }
  for (const chip of chips.children) chip.setAttribute("aria-pressed", String(chip.dataset.tool === tool));
}

// All apps plus each app that started a session in range. Rebuilt only when that set changes, so focus stays on its chip.
function renderApps(sessions) {
  const values = [...new Set(sessions.map(s => s.via).filter(Boolean))].sort((a, b) => viaName(a).localeCompare(viaName(b)));
  if (app && !values.includes(app)) app = "";
  const chips = get("app-chips");
  chips.hidden = !values.length;
  if (chips.dataset.values !== values.join("\n")) {
    chips.dataset.values = values.join("\n");
    chips.replaceChildren(...["", ...values].map(value => {
      const chip = el("button", null, value ? viaName(value) : "All apps");
      chip.type = "button";
      chip.dataset.app = value;
      return chip;
    }));
  }
  for (const chip of chips.children) chip.setAttribute("aria-pressed", String(chip.dataset.app === app));
}

function showSession(s) {
  text("sheet-kicker", s.tool ?? TOOL_NAMES[s.source] ?? s.source);
  text("sheet-title", s.folder ?? "No folder");
  const facts = el("dl", "facts");
  const buildFacts = data => {
    const start = data.firstAt ?? data.startedAt;
    const end = data.lastAt ?? data.endedAt;
    const modelName = data.models?.[0]?.model ?? data.model ?? "Unknown model";
    const roleLabel = data.subagentCost > 0 && !(data.mainCost > 0) ? "Subagent" : null;
    const rows = [
      ["Cost", costText(data)],
      ...(data.branch ? [["Branch", data.branch]] : []),
      ["Model", modelName],
      ["Started", start ? started.format(new Date(start)) : "Not known"],
      ["Length", start && end ? duration(new Date(end) - new Date(start)) : "Not known"],
      ["Input", `${compact(data.input)} tokens`],
      ["From cache", data.input > 0 ? percent((data.cached ?? 0) / data.input) : "None"],
      ["Output", `${compact(data.output)} tokens`],
      ...(roleLabel ? [["Role", roleLabel]] : []),
      ...(data.account ? [["Account", data.account]] : []),
    ];
    facts.replaceChildren(...rows.flatMap(([term, value]) => [el("dt", null, term), el("dd", null, value)]));
  };
  buildFacts(s);
  const body = get("sheet-body");
  body.replaceChildren(facts);
  openSheet(get("sheet"), get("sheet-title"));
  if (!s.id || typeof harbor.sessionDetail !== "function") return;
  void harbor.sessionDetail(s.id, s.source).then(detail => {
    if (!detail || !facts.isConnected) return;
    buildFacts({ ...s, ...detail, folder: detail.project ?? s.folder, model: detail.models?.[0]?.model ?? s.model });
    if (detail.mainCost > 0 && detail.subagentCost > 0 && detail.cost > 0) {
      const sec = el("div", "sheet-section agent-share");
      sec.append(el("h3", null, "Main agent and subagents"));
      const bar = el("div", "split");
      const mainBar = el("i", "main");
      const subBar = el("i", "sub");
      mainBar.style.width = ((detail.mainCost / detail.cost) * 100).toFixed(1) + "%";
      subBar.style.width = ((detail.subagentCost / detail.cost) * 100).toFixed(1) + "%";
      bar.append(mainBar, subBar);
      const legend = el("p", "note");
      const k = cls => { const key = el("span", "key " + cls); key.setAttribute("aria-hidden", "true"); return key; };
      const part = (cls, name, val) => { const item = el("span"); item.append(k(cls), `${name} ${money(val)} (${percent(val / detail.cost)})`); return item; };
      legend.append(part("main", "Main agent", detail.mainCost), part("sub", "Subagents", detail.subagentCost));
      sec.append(bar, legend);
      body.append(sec);
    }
    if (detail.models?.length) {
      const sec = el("div", "sheet-section");
      sec.append(el("h3", null, "Models in this session"));
      const list = el("ol", "rank");
      const top = Math.max(0, ...detail.models.map(m => m.cost)) || 1;
      const multi = detail.models.length > 1;
      for (const m of detail.models) {
        const sub = `${plural(m.calls, "call", "calls")}${m.input > 0 ? " · " + percent((m.cached ?? 0) / m.input) + " cached" : ""}`;
        list.append(rankItem(m.model, sub, m.cost, multi ? [["vital", Math.max(2, (m.cost / top) * 100)]] : [], makerLogo(m.model)));
      }
      sec.append(list);
      body.append(sec);
    }
    if (detail.recentCalls?.length) {
      const sec = el("div", "sheet-section");
      sec.append(el("h3", null, `Recent calls (${Math.min(12, detail.recentCalls.length)})`));
      const scroll = el("div", "scroll");
      const table = el("table");
      const thead = el("thead");
      const hrow = el("tr");
      for (const [label, cls] of [["Time", null], ["Model", null], ["Tokens", "num"], ["Cost", "num"]]) hrow.append(el("th", cls, label));
      thead.append(hrow);
      const tbody = el("tbody");
      for (const c of detail.recentCalls.slice(0, 12)) {
        const tr = el("tr");
        tr.append(
          el("td", "muted", clock.format(new Date(c.at))),
          el("td", null, c.model ?? "Unknown"),
          el("td", "num", compact((c.input ?? 0) + (c.output ?? 0))),
          el("td", "num strong", c.cost == null ? "No price" : money(c.cost)),
        );
        tbody.append(tr);
      }
      table.append(thead, tbody);
      scroll.append(table);
      sec.append(scroll);
      body.append(sec);
    }
  }).catch(() => {});
}

// Sheets are native modal dialogs, so the page behind is inert and Escape or the backdrop closes them.
// Focus goes back to the opener, found again by its key when a refresh redrew it meanwhile.
function openSheet(dialog, focus) {
  const opener = document.activeElement;
  const key = opener?.dataset.key;
  dialog.addEventListener("close", () => (opener?.isConnected ? opener
    : key && document.querySelector(`[data-key="${CSS.escape(key)}"]`))?.focus(), { once: true });
  dialog.showModal();
  focus.focus();
}

// Chart cells carry a readout line instead of a mouse-only tooltip. Hover or the arrow keys pick a cell.
function pick(chart, index) {
  const cells = chart.querySelectorAll("[data-label]");
  if (!cells.length) return null;
  // A chart that never had a cell has no place yet, so NaN starts at the first one.
  const at = Math.max(0, Math.min(cells.length - 1, index) || 0);
  chart.querySelector(".cur")?.classList.remove("cur");
  cells[at].classList.add("cur");
  chart.dataset.at = at;
  const line = get(chart.id + "-readout");
  if (line.textContent !== cells[at].dataset.label) line.textContent = cells[at].dataset.label;
  return cells[at];
}

// After a redraw the readout stays where the keyboard left it, or shows the latest cell.
const settle = chart => pick(chart, chart === document.activeElement ? Number(chart.dataset.at) : Infinity);

// Suggestions. Main works them out from the ledger when the view opens, then at most once a minute while it stays open.

let suggested = null;
let suggestedAt = 0;
let suggesting = false;
async function loadSuggestions() {
  if (suggesting || get("view-suggestions").hidden || Date.now() - suggestedAt < 60000) return;
  suggesting = true;
  try {
    suggested = await harbor.suggestions();
    suggestedAt = Date.now();
  } catch (error) {
    say(errorText(error), true);
  } finally {
    suggesting = false;
  }
  if (state) renderSuggestions();
}

// Each run takes a number, so an older run that ends late neither draws over a newer table nor turns the button on.
let comparisonRun = 0;
// A table already on screen stays, dimmed and busy, until the new one swaps in, so the card keeps its height.
let comparisonTable = false;
async function runComparison() {
  const run = ++comparisonRun;
  const button = get("comparison-run");
  const results = get("comparison-results");
  button.disabled = true;
  if (comparisonTable) results.setAttribute("aria-busy", "true");
  else results.replaceChildren(el("p", "note", "Calculating price comparison…"));
  try {
    const data = await harbor.modelComparison(Number(get("comparison-range").value));
    if (run !== comparisonRun) return;
    const coverage = `${count(data.calls)} eligible calls · ${count(data.snapshots)} session snapshots excluded · ${count(data.incomplete)} incomplete rows excluded`;
    comparisonTable = data.calls > 0;
    if (!data.calls) {
      results.replaceChildren(el("p", "note", coverage));
    } else {
      const table = el("table", "roles");
      const scroll = el("div", "scroll");
      const head = el("tr");
      for (const name of ["Model", "Estimated price"]) {
        const th = el("th", name === "Model" ? null : "num", name);
        th.scope = "col";
        head.append(th);
      }
      const thead = el("thead");
      thead.append(head);
      const body = el("tbody");
      let page = 0;
      const search = el("input");
      search.type = "search";
      search.placeholder = "Search models";
      search.setAttribute("aria-label", "Search comparison models");
      const previous = el("button", "btn small", "Previous");
      const next = el("button", "btn small", "Next");
      const pageLabel = el("span", "note");
      const none = el("p", "note", "No model matches.");
      const showPage = () => {
        body.replaceChildren();
        const models = data.models.filter(item => item.model.toLowerCase().includes(search.value.toLowerCase()));
        for (const item of models.slice(page * 50, (page + 1) * 50)) {
          const row = el("tr");
          const name = el("td", null, item.model);
          if (state?.settings?.compareModels?.includes(item.model)) name.append(" ", el("span", "chip off", "Added"));
          const cost = item.cost == null ? el("td", "num muted", "No price") : el("td", "num", money(item.cost));
          row.append(name, cost);
          body.append(row);
        }
        none.hidden = models.length > 0;
        scroll.hidden = !models.length;
        previous.disabled = page === 0;
        next.disabled = (page + 1) * 50 >= models.length;
        pageLabel.textContent = `Page ${page + 1} of ${Math.max(1, Math.ceil(models.length / 50))}`;
      };
      search.addEventListener("input", () => { page = 0; showPage(); });
      previous.addEventListener("click", () => { page--; showPage(); });
      next.addEventListener("click", () => { page++; showPage(); });
      showPage();
      table.append(thead, body);
      scroll.append(table);
      const pager = el("div", "actions");
      pager.append(previous, pageLabel, next);
      results.replaceChildren(el("p", "note", coverage), search, scroll, none, pager);
    }
  } catch (error) {
    if (run === comparisonRun) {
      comparisonTable = false;
      results.replaceChildren(el("p", "note", errorText(error)));
    }
  } finally {
    if (run === comparisonRun) {
      button.disabled = false;
      results.removeAttribute("aria-busy");
    }
  }
}
get("comparison-run").addEventListener("click", runComparison);

// Sends one add or remove for main to apply to its saved list, then redraws a comparison already on screen so no row is stale.
async function setCompareModels(button, edit, done, focus) {
  await act(button, () => harbor.setSetting("compareModels", edit), done);
  focus?.();
  if (get("comparison-results").children.length) await runComparison();
}

// Where each copied line goes, in each tool's own terms. {dir} is the folder of the seat the card plans for.
const WHERE = {
  "claude-code": { main: "Type it in Claude Code. It switches this session and becomes the default for new ones.",
    start: "Run it in a terminal from your project's folder. It starts a new Claude Code session with that folder's account and this model.",
    sub: "Goes in a subagent's file in .claude/agents.", roles: "Line for a subagent",
    prompt: "Paste it into Claude Code and write your task after Task:. Claude picks each subagent's model by these aliases.",
    pins: "Add these to the env block of {dir}/settings.json and start a new session, so haiku, sonnet and opus stay on the versions above. Remove them to follow newer versions." },
  codex: { main: "Goes near the top of {dir}/config.toml. New sessions use it.",
    start: "Run it in a terminal from your project's folder. It starts a new Codex session with that folder's account and this model.",
    sub: "Goes at the end of {dir}/config.toml.", roles: "Lines for an agent file",
    prompt: "Paste it into Codex and write your task after Task:. A model and effort asked for in a prompt win over the [agents] defaults." },
  copilot: { main: "Type it in Copilot CLI. It switches this session only. Put --global after /model to make it the default for new sessions too.",
    sub: "Goes in the frontmatter of an agent file in ~/.copilot/agents or .github/agents, beside its description.", roles: "Line for an agent file",
    prompt: "Paste it into Copilot CLI and write your task after Task:. A model asked for when a subagent starts wins over /subagents and agent files. One Copilot cannot use falls back to the session's model." },
};

function copyButton(id, label) {
  const button = el("button", "btn small", "Copy");
  button.type = "button";
  button.dataset.copy = id;
  button.setAttribute("aria-label", label);
  return button;
}

function codeBlock(id, value, label) {
  const code = el("div", "code");
  const pre = el("pre", "mono", value);
  pre.id = id;
  code.append(pre, copyButton(id, label));
  return code;
}

// A link to a vendor page, opened in the system browser, with the day it was read.
function sourceLink(item) {
  const link = el("a", null, item.title);
  link.href = item.source;
  link.dataset.source = "";
  return [link, el("span", "sub", `Checked ${fullDay.format(localDay(item.checked))}`)];
}

function part(title, ...content) {
  const box = el("div", "part");
  box.append(el("h3", null, title), ...content);
  return box;
}

// A verdict in bold, why, and the line to copy with where it goes. A command that starts the tool comes in the shell
// picked for the other commands.
function advice(toolName, title, item, id, where) {
  const box = part(title);
  const why = el("p");
  if (item.head) why.append(el("b", null, item.head), " ");
  why.append(item.text);
  box.append(why);
  const line = item.start ? (shell === "windows" ? item.start.powershell : shortCommand(item.start.posix)) : item.line;
  if (line) box.append(codeBlock(id, line, `Copy the ${toolName} ${title.toLowerCase()} line`), el("p", "note", where));
  return box;
}

// The seat each card plans for once the person picks one, by limit source. Until then, or once that seat is gone, a
// card plans for the seat with the most room.
const plannedSeat = new Map();
function seatPicker(tool, plan) {
  const select = el("select");
  select.id = `sg-${tool.source}-seat`;
  select.dataset.key = select.id;
  select.append(...tool.plans.map((item, i) => {
    const option = el("option", null, seatName(tool.source, item.seat));
    option.value = String(i);
    return option;
  }));
  select.value = String(tool.plans.findIndex(item => item.seat === plan.seat));
  select.addEventListener("change", () => {
    plannedSeat.set(tool.source, tool.plans[Number(select.value)].seat);
    renderSuggestions();
  });
  const box = el("span", "select");
  box.append(select);
  const label = el("label", "field", "Plan for");
  label.append(box);
  return label;
}

function rolesTable(tool, id, where) {
  const head = el("tr");
  head.append(...["Kind of work", "Model", where.roles, "Source"].map(label => { const th = el("th", null, label); th.scope = "col"; return th; }));
  const body = el("tbody");
  body.append(...tool.roles.map((row, i) => {
    const kind = el("th", null, row.work);
    kind.scope = "row";
    const model = el("td", "strong", row.name);
    if (row.effort) model.append(el("span", "sub", `${capital(row.effort)} effort`));
    model.append(el("span", "sub", row.price?.text ?? "No price in the list yet"));
    if (row.price?.tier) model.append(el("span", "sub", row.price.tier));
    const code = el("code", null, row.line);
    code.id = `${id}-role-${i}`;
    const line = el("span", "copyline");
    line.append(code, copyButton(code.id, `Copy the ${tool.name} line for ${row.work.toLowerCase()}`));
    const cell = el("td");
    cell.append(line);
    // A row no doc settles says so instead of linking a page that does not back it.
    const source = el("td");
    if (row.own) source.append("Usage Harbor's own mapping", el("span", "sub", row.note));
    else source.append(...sourceLink(row));
    const tr = el("tr");
    tr.append(kind, model, cell, source);
    return tr;
  }));
  const thead = el("thead");
  thead.append(head);
  const table = el("table", "roles");
  table.append(thead, body);
  const scroll = el("div", "scroll");
  scroll.append(table);
  return scroll;
}

function toolCard(tool) {
  const id = `sg-${tool.source}`;
  const plan = tool.plans.find(item => plannedSeat.has(tool.source) && item.seat === plannedSeat.get(tool.source)) ?? tool;
  // Files the lines go in sit in the planned seat's folder.
  const home = seatHome(tool.source, plan.seat);
  const dir = home ? tilde(home.dir) : `~/.${tool.source}`;
  const where = Object.fromEntries(Object.entries(WHERE[tool.tool]).map(([key, value]) => [key, value.replace("{dir}", dir)]));
  const limit = state.limits?.[tool.source];
  const card = el("section", "card suggest");
  card.setAttribute("aria-labelledby", id + "-title");
  const name = el("h2", "tool-name");
  name.id = id + "-title";
  name.append(logo(tool.tool, tool.name), tool.name);
  if (tool.pick) name.append(el("span", "chip", "Most room"));
  const head = el("div", "card-head center");
  // The plan named is the planned account's, as the lines below are. Only the default reading carries Codex's plan.
  head.append(name, el("span", "note", planLabel(tool.source, plan.seat && plan.seat !== limit?.seat ? { seat: plan.seat } : limit)));

  const answer = el("div", "answer");
  if (tool.plans.length > 1) answer.append(seatPicker(tool, plan));
  answer.append(el("p", "mid", plan.answer));
  if (plan.estimate) answer.append(el("p", "note", plan.estimate));

  // Every seat's bars, each with the hours of work its own plan finds left.
  const room = part("Room left");
  const seats = limit?.bySeat ?? [];
  if (seats.length) {
    const list = el("div", "seats");
    list.append(...seats.map(reading => {
      const own = tool.plans.find(item => item.seat === reading.seat);
      return seatRow(tool.source, reading, tool.name, "sg-", own && Object.fromEntries(own.room.map(window => [window.name, window.text])));
    }));
    room.append(list);
  } else {
    const none = el("p", "note", `No limit reading from ${tool.name} yet. `);
    const link = el("a", null, "See Sources and settings");
    link.href = "#settings";
    none.append(link, ".");
    room.append(none);
  }

  const models = el("div", "models");
  models.append(advice(tool.name, "Main model", plan.main, id + "-main", plan.main.start ? where.start : where.main),
    advice(tool.name, "Subagents", plan.subagents, id + "-sub", where.sub));
  // With two lines the first is the count and the second how to redeem, which reads as a note.
  const [first, ...rest] = tool.resets;
  const resets = part("Resets", el("p", rest.length ? null : "note", first), ...rest.map(line => el("p", "note", line)));
  const roles = part("A model for each kind of work", rolesTable(tool, id, where));
  roles.append(...tool.notes.map(item => {
    const note = el("p", "note", `${item.text} From `);
    note.append(sourceLink(item)[0], `, checked ${fullDay.format(localDay(item.checked))}.`);
    return note;
  }));
  const prompt = part("Prompt for your agent", codeBlock(id + "-prompt", plan.prompt, `Copy the ${tool.name} prompt`), el("p", "note", where.prompt));
  if (tool.pins) prompt.append(codeBlock(id + "-pins", tool.pins, `Copy the ${tool.name} version pins`), el("p", "note", where.pins));
  card.append(head, answer, room, models, roles, prompt, resets);
  return card;
}

function otherToolCard(item) {
  const displayName = TOOL_NAMES[item.source] ?? item.name;
  const card = el("section", "card suggest");
  const head = el("div", "card-head center");
  const title = el("h2", "tool-name");
  title.append(logo(item.source, displayName), displayName, el("span", "chip off", "Observed · no limit feed"));
  // A total with unpriced calls reads No price, or names the calls it leaves out, never a bare $0.00.
  const some = item.cost > 0 && item.unpriced > 0 ? `${plural(item.unpriced, "call has", "calls have")} no price · ` : "";
  head.append(title, el("span", "note", `${costText(item)} · ${some}14 days`));

  const summary = el("p", "note", [
    plural(item.calls, "call", "calls"),
    item.sessions ? plural(item.sessions, "session", "sessions") : null,
    item.cacheRate != null ? `${percent(item.cacheRate)} cached` : null,
  ].filter(Boolean).join(" · "));

  const table = el("table", "roles");
  const thead = el("thead");
  const hrow = el("tr");
  for (const [label, cls] of [["Model", null], ["Calls", "num"], ["Share", "num"], ["Cache", "num"], ["14d cost", "num"]]) {
    const th = el("th", cls, label);
    th.scope = "col";
    hrow.append(th);
  }
  thead.append(hrow);
  const tbody = el("tbody");
  for (const m of item.models ?? []) {
    const tr = el("tr");
    const mod = el("td", "strong");
    const wrap = el("span", "tool");
    wrap.append(makerLogo(m.model), m.model);
    mod.append(wrap, ...(m.price?.text ? [el("span", "sub", m.price.text)] : []));
    tr.append(
      mod,
      el("td", "num", count(m.calls)),
      el("td", "num muted", m.cost > 0 ? percent(m.share) : "None"),
      el("td", "num muted", m.cacheRate != null ? percent(m.cacheRate) : "None"),
      el("td", "num strong", costText(m)),
    );
    tbody.append(tr);
  }
  table.append(thead, tbody);
  const scroll = el("div", "scroll");
  scroll.append(table);

  card.append(head, summary, scroll);
  if (item.note) card.append(el("p", null, item.note));
  card.append(el("p", "note", "No plan-limit feed from this tool, so headroom hours are not estimated."));
  return card;
}

function logAdviceCard(finding) {
  const card = el("section", "card");
  const title = finding.kind === "tiny-output" ? "Higher-priced model calls with tiny output" : "Low measured cache reuse";
  const thresholds = finding.thresholds ?? { output: 32, inputPrice: 5, minimums: [1024], reuse: 0.5 };
  const detail = finding.kind === "tiny-output"
    ? `Output was 1 to ${count(thresholds.output)} tokens and the model input price was at least ${money(thresholds.inputPrice)} per million tokens.`
    : `Applicable cache minimums were ${thresholds.minimums.map(count).join(", ")} input tokens excluding cache writes, with measured cache read below ${percent(thresholds.reuse)}.`;
  let cost = "Cost unavailable.";
  if (finding.cost != null) {
    const label = finding.unpriced ? "Known cost" : "Cost";
    const missing = finding.unpriced ? " (some call costs unavailable)" : "";
    cost = `${label}: ${money(finding.cost)}${missing}.`;
  }
  card.append(el("h2", null, title), el("p", null, `${plural(finding.count, "call", "calls")} from supported per-response sources in the last 14 days. ${detail}`),
    el("p", "note", cost));
  const links = el("div", "row");
  for (const [index, session] of finding.sessions.entries()) {
    const folder = session.folder ? " · " + session.folder : "";
    const button = el("button", "btn small", `Session ${index + 1}${folder}`);
    button.type = "button";
    button.addEventListener("click", () => showSession(session));
    links.append(button);
  }
  card.append(links);
  return card;
}

function renderSuggestions() {
  const prices = state.prices ?? {};
  text("suggest-prices", `Prices per 1M tokens are API list prices for each exact version, from ${/litellm/i.test(prices.source ?? "") || !prices.source
    ? "the open LiteLLM price list" : prices.source}${prices.updatedAt ? `, updated ${dateTime.format(new Date(prices.updatedAt))}` : ""}.`);
  if (!suggested) return;
  text("suggest-summary", suggested.summary);
  const list = get("suggest-tools");
  // A redraw replaces every button and link, so keyboard focus moves back to the same control or position.
  const active = document.activeElement;
  const activeId = active?.id && list.contains(active) ? active.id : null;
  const focusable = () => [...list.querySelectorAll("button, a, select")];
  const at = focusable().indexOf(active);
  const items = suggested.tools.map(toolCard);
  items.push(...(suggested.logAdvice ?? []).map(logAdviceCard));
  const others = suggested.otherTools ?? [];
  if (others.length) {
    const heading = el("h2", "other-tools-head", "Other active tools (last 14 days)");
    items.push(heading, ...others.map(otherToolCard));
  }
  list.replaceChildren(...(items.length ? items
    : [el("p", "empty", "Use any supported AI tool on this computer and suggestions appear here.")]));
  const restored = activeId ? list.querySelector(`#${CSS.escape(activeId)}`) : null;
  (restored || (at >= 0 ? focusable()[at] : null))?.focus({ preventScroll: true });
}

// Budgets

function renderBudgets() {
  const relay = state.relay ?? {};
  const paused = !!state.settings?.relayPaused;
  // A relay that did not start serves nothing, so the switch reads off and no address is offered, as another program may hold the port.
  const down = !relay.running;
  get("relay-on").checked = !paused && !down;
  get("relay-on").disabled = down;
  const hasRelayUse = (state.budgets ?? []).length > 0 || (relay.recent ?? []).length > 0;
  const isRelayOpen = !down && (relayDetailsOpen ?? (!paused && hasRelayUse));
  const rToggle = get("relay-details-toggle");
  rToggle.hidden = down;
  rToggle.setAttribute("aria-expanded", String(isRelayOpen));
  rToggle.textContent = isRelayOpen ? "Hide setup" : "Show setup";
  get("relay-details").hidden = !isRelayOpen;
  get("relay-urls").hidden = get("relay-snippet").hidden = down;
  const line = get("relay-state");
  line.className = "note" + (relay.error ? " c-clay" : "");
  line.textContent = relay.error ? relay.error
    : paused ? "Paused. Apps pointed here get an error until you turn it back on."
    : relay.running ? `Running on 127.0.0.1:${relay.port}.` : "Not running.";
  const urls = relay.baseUrls ?? {};
  get("url-openai").value = urls.openai ?? "";
  get("url-anthropic").value = urls.anthropic ?? "";
  for (const radio of document.querySelectorAll("[name=shell]")) radio.checked = radio.value === shell;
  // PowerShell, the Windows default, sets a variable with $env: where other shells use export.
  text("connect-snippet", shell === "windows"
    ? `$env:OPENAI_BASE_URL="${urls.openai ?? ""}"\n$env:ANTHROPIC_BASE_URL="${urls.anthropic ?? ""}"`
    : `export OPENAI_BASE_URL=${urls.openai ?? ""}\nexport ANTHROPIC_BASE_URL=${urls.anthropic ?? ""}`);

  // Redrawing would discard a limit or price the user is typing.
  if (!get("caps").contains(document.activeElement)) renderCaps();
  if (!get("plans-form").contains(document.activeElement)) {
    get("plan-anthropic").value = state.plans?.anthropic?.monthly ?? "";
    get("plan-openai").value = state.plans?.openai?.monthly ?? "";
  }
  if (!get("plan-accounts").contains(document.activeElement)) renderPlanAccounts();

  const recent = relay.recent ?? [];
  get("relay-calls-empty").hidden = recent.length > 0;
  get("relay-calls").replaceChildren(...recent.map(call => {
    const row = el("tr");
    const app = el("td", null, call.client);
    if (call.keyHint) app.append(el("span", "muted", " " + call.keyHint));
    const ok = call.status >= 200 && call.status < 300;
    const result = call.status === 429 ? "429 Stopped by limit" : ok ? `${call.status} OK` : `${call.status} Error`;
    // A call from before today carries its day, so it does not read as today's.
    const at = new Date(call.at);
    row.append(el("td", "muted", at.toDateString() === new Date().toDateString() ? clockSeconds.format(at) : started.format(at)), app, el("td", null, call.model ?? call.endpoint),
      el("td", ok ? null : "c-clay", result), el("td", "num muted", call.milliseconds == null ? "" : `${number.format(call.milliseconds)} ms`),
      el("td", "num strong", money(call.cost)));
    return row;
  }));
}

function renderPlanAccounts() {
  const accounts = state.planAccounts ?? [];
  const box = get("plan-accounts");
  const toggle = get("plan-accounts-toggle");
  const saved = accounts.some(a => a.monthly != null);
  // A saved price stays editable after the other accounts age out of the 30 days, as Overview still uses it.
  const editable = accounts.length >= 2 || saved;
  toggle.hidden = !editable;
  const open = editable && (planAccountsOpen ?? saved);
  toggle.setAttribute("aria-expanded", String(open));
  toggle.textContent = open ? "Hide per-account pricing" : `Per-account pricing (${accounts.length})`;
  box.hidden = !open;
  if (!open) return;
  const cleanTier = raw => {
    if (!raw) return "";
    const slug = String(raw).toLowerCase();
    if (slug === "prolite") return "Pro Lite";
    return raw.split("_").map(capital).join(" ");
  };
  box.replaceChildren(
    el("p", "note", "Per-account subscription prices override the provider default above."),
    ...accounts.map((acc, i) => {
      const row = el("div", "plan-account-row");
      const meta = el("div", "meta");
      const providerLabel = acc.provider === "anthropic" ? "Claude" : "ChatGPT";
      const tier = cleanTier(acc.seatTier);
      const org = acc.orgName && acc.orgName.toLowerCase() !== "default" ? acc.orgName
        : (!tier && acc.label ? acc.label : null);
      const title = [providerLabel, org, tier].filter(Boolean).join(" · ");
      meta.append(el("b", null, title), el("span", "note", `30-day API value ${money(acc.value)}`));
      const form = el("form");
      form.autocomplete = "off";
      const wrap = el("label", "dollar", "$");
      const input = el("input");
      Object.assign(input, { id: "plan-acc-" + i, type: "number", min: "0", max: "100000", step: "1", placeholder: "Default", value: acc.monthly ?? "" });
      input.setAttribute("aria-label", `Monthly price for ${title}`);
      wrap.append(input);
      const save = el("button", "btn small", "Save");
      save.type = "submit";
      form.append(wrap, save);
      form.addEventListener("submit", event => {
        event.preventDefault();
        const val = input.value === "" ? null : Number(input.value);
        void act(save, async () => { await harbor.setPlan(acc.key, val); document.activeElement?.blur(); },
          val == null ? `Cleared custom plan price for ${title}.` : `Saved ${money(val)}/mo for ${title}.`)
          // Clearing the only saved price hides the editor and its toggle, so focus goes to the provider's price.
          .then(() => refocus(null, toggle.hidden ? `plan-${acc.provider === "anthropic" ? "anthropic" : "openai"}` : "plan-accounts-toggle"));
      });
      row.append(meta, form);
      return row;
    }),
  );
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
  renderStatusline();
  renderSpendWarning();
  renderThresholds();
  renderAccounts();
  renderFolderTools();
  renderServers();
  get("provider-status").checked = !!settings.providerStatus;
  const checkUpdates = get("check-updates");
  checkUpdates.checked = settings.checkUpdates !== false;
  checkUpdates.setAttribute("aria-checked", String(checkUpdates.checked));
  for (const radio of document.querySelectorAll("[name=theme]")) radio.checked = radio.value === (settings.theme ?? "system");
  const sources = state.sources ?? [];
  const items = [], unavailable = [];
  const sourceFocus = document.activeElement?.dataset?.key;
  let unavailableHadFocus = false;
  for (const source of sources) {
    if (source.account) continue;
    const item = el("li");
    const body = el("div", "body");
    const title = el("p", null, source.name);
    const on = enabled[source.id] !== false;
    title.append(el("span", source.error ? "chip stop" : !on || source.reading || !source.found ? "chip off" : "chip",
      source.error ? "Problem" : !on ? "Off" : source.reading ? "Reading" : !source.found ? "Not found" : "Found"));
    body.append(title);
    const where = el("p");
    where.append(el("code", null, tilde(source.roots?.[0]) ?? "No folder"), " · ",
      source.reading ? readingText(source) : source.found
        ? `${plural(source.files ?? 0, "file", "files")} · ${plural(source.rows ?? 0, "call", "calls")}${source.lastAt ? " · latest " + ago(source.lastAt) : ""}`
        : on ? "Not on this computer" : "Turned off");
    body.append(where);
    if (source.error) body.append(el("p", "error", source.error));
    const folders = folderParts(source, sources, settings);
    body.append(...folders);
    const label = el("label", "switch", "Read");
    const toggle = el("input");
    Object.assign(toggle, { type: "checkbox", checked: on });
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-label", `Read ${source.name} logs`);
    toggle.dataset.key = "source:" + source.id;
    toggle.addEventListener("change", () => void act(null, () => harbor.setSetting("source:" + source.id, toggle.checked),
      toggle.checked ? `Reading ${source.name} again.` : `Stopped reading ${source.name}. Numbers already counted stay.`));
    label.append(toggle);
    item.append(logo(source.id, source.name), body, label);
    if (on && !source.found && !source.reading && !source.error && !folders.length) {
      unavailable.push(item);
      unavailableHadFocus ||= sourceFocus === toggle.dataset.key;
    } else {
      items.push(item);
    }
  }
  const relayItem = el("li");
  const relayBody = el("div", "body");
  const relayTitle = el("p", null, "API keys through the relay");
  relayTitle.append(el("span", relay.running && !settings.relayPaused ? "chip" : "chip off", relay.error ? "Off" : settings.relayPaused ? "Paused" : relay.running ? "On" : "Off"));
  const relayWhere = el("p");
  const link = el("a", null, "limits in Budgets");
  link.href = "#budgets";
  relayWhere.append(el("code", null, relay.port ? `127.0.0.1:${relay.port}` : "Not running"), " · ", link);
  relayBody.append(relayTitle, relayWhere);
  relayItem.append(logo("relay", "API"), relayBody);
  get("sources").replaceChildren(...items, relayItem);
  const disclosure = get("unavailable-sources-toggle");
  const unavailableList = get("unavailable-sources-list");
  get("unavailable-sources").hidden = !unavailable.length;
  disclosure.textContent = `Tools not found (${count(unavailable.length)})`;
  unavailableList.replaceChildren(...unavailable);
  if (unavailableHadFocus && unavailableList.hidden) disclosure.focus({ preventScroll: true });
  renderPrices(settings);
}

// Plain names for the provider ids in the price list. Bedrock's two price lists share a name, and so do Vertex AI's two
// Gemini lists, so each pair shows as one group. An id not named here is tidied: words split and capitalised.
const PROVIDER_NAMES = {
  anthropic: "Anthropic", openai: "OpenAI", gemini: "Google Gemini", xai: "xAI", deepseek: "DeepSeek", moonshot: "Moonshot AI",
  dashscope: "Alibaba Cloud (DashScope)", mistral: "Mistral", codestral: "Mistral Codestral", zai: "Z.ai", bigmodel: "Zhipu BigModel",
  vertex_ai: "Google Vertex AI (Gemini models)", "vertex_ai-language-models": "Google Vertex AI (Gemini models)",
  "vertex_ai-anthropic_models": "Google Vertex AI (Anthropic models)", "vertex_ai-openai_models": "Google Vertex AI (OpenAI models)",
  "vertex_ai-deepseek_models": "Google Vertex AI (DeepSeek models)", "vertex_ai-moonshot_models": "Google Vertex AI (Moonshot models)",
  "vertex_ai-qwen_models": "Google Vertex AI (Qwen models)", "vertex_ai-mistral_models": "Google Vertex AI (Mistral models)",
  "vertex_ai-zai_models": "Google Vertex AI (Z.ai models)", bedrock: "Amazon Bedrock", bedrock_converse: "Amazon Bedrock",
  groq: "Groq", fireworks_ai: "Fireworks AI", together_ai: "Together AI", openrouter: "OpenRouter",
};
const providerName = id => PROVIDER_NAMES[id] ?? id.split(/[_-]+/).filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1)).join(" ");

function renderCompareModels(settings) {
  const pinned = settings.compareModels ?? [];
  renderCompareCatalog(settings);
  text("compare-model-count", `${pinned.length} of 10 added.`);
  get("compare-model-pins").replaceChildren(...pinned.map((model, i) => {
    const item = el("li");
    const remove = el("button", "btn small", "Remove");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove ${model}`);
    remove.dataset.key = "compare:" + model;
    remove.addEventListener("click", () => {
      // Transfer focus before disabling Remove so a later state push can restore the surviving control.
      focusAfterCompareRemove(remove, pinned[i + 1], pinned[i - 1]);
      void setCompareModels(remove, { remove: model }, `Removed ${model} from the comparison.`);
    });
    item.append(el("span", null, model), remove);
    return item;
  }));
}

function renderPrices(settings) {
  const prices = state.prices ?? {};
  const source = /litellm/i.test(prices.source ?? "") || !prices.source ? "the open LiteLLM price list" : prices.source;
  text("prices-meta", [`From ${source}`, prices.updatedAt ? `updated ${dateTime.format(new Date(prices.updatedAt))}` : null,
    prices.models ? plural(prices.models, "model", "models") : null, "USD per 1 million tokens"].filter(Boolean).join(" · "));
  get("auto-prices").checked = settings.autoPrices ?? prices.autoUpdate ?? true;
  const all = prices.unpriced ?? [];
  const unpriced = all.filter(u => !NO_PUBLIC_PRICE[u.model]);
  get("unpriced").hidden = !all.length;
  text("unpriced-title", unpriced.length ? `${plural(unpriced.length, "model has", "models have")} no price yet` : "Left out of the totals");
  // Models nobody can price are listed for honesty, without asking for a price.
  const internal = all.filter(u => NO_PUBLIC_PRICE[u.model]).map(u => {
    const item = el("li");
    item.append(el("code", null, u.model), el("span", "note", ` · ${plural(u.calls, "call", "calls")} · ${NO_PUBLIC_PRICE[u.model]}, which has no public price`));
    return item;
  });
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
  }), ...internal);
  renderOverrides();
  renderGeneral(settings);
}

function renderGeneral(settings) {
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
  // Where the system cannot open apps at login the switch reads off, as nothing will open.
  login.checked = !!settings.openAtLogin && settings.loginItemSupported !== false;
  get("show-error-log").hidden = get("delete-error-log").hidden = !state.errorLog;
  login.disabled = settings.loginItemSupported === false;
  get("login-note").hidden = settings.loginItemSupported !== false;
  get("tray-title").checked = !!settings.trayTitle;
  get("advice-level").value = settings.adviceLevel ?? "balanced";
  const trayMode = settings.trayTitleMode ?? (settings.trayTitle ? "cost" : "off");
  for (const radio of document.querySelectorAll("[name=tray-title-mode]")) radio.checked = radio.value === trayMode;
  get("digest-auto").checked = settings.digestAuto === true;
  text("digest-folder-path", settings.digestError || (settings.digestAuto ? tilde(settings.digestFolder) : "Off by default."));
  function renderPhone() {
    get("phone-view").checked = !!state.phone;
    if (state.phone && get("status").textContent === "Select an available private local network.") say("");
    const phoneInterface = get("phone-interface"), selectedPhone = phoneInterface.value;
    const placeholder = el("option", null, (state.phoneInterfaces ?? []).length ? "Select a network" : "No private network address available");
    placeholder.value = "";
    phoneInterface.replaceChildren(placeholder);
    for (const item of state.phoneInterfaces ?? []) {
      const option = el("option", null, `${item.name} (${item.address})`);
      option.value = JSON.stringify([item.name, item.address, item.netmask]);
      phoneInterface.append(option);
    }
    // Main sends the network it serves on, so the picker shows it after a reopen and keeps it after Off.
    phoneInterface.value = state.phone ? state.phone.address ?? "" : selectedPhone;
    phoneInterface.disabled = !!state.phone;
    phoneReady();
    const qr = get("phone-qr");
    qr.toggleAttribute("hidden", !state.phone);
    qr.replaceChildren();
    if (state.phone) {
      qr.setAttribute("viewBox", "0 0 49 49");
      const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      bg.setAttribute("width", 49); bg.setAttribute("height", 49); bg.setAttribute("fill", "white"); qr.append(bg);
      const matrix = phoneQr(state.phone.url);
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", matrix.flatMap((row, y) => row.flatMap((on, x) => on ? [`M${x + 4} ${y + 4}h1v1h-1z`] : [])).join(""));
      path.setAttribute("fill", "black"); qr.append(path);
    }
  }
  renderPhone();
  const syncDir = settings.syncFolder;
  text("sync-folder-path", syncDir ? tilde(syncDir) : "Not configured.");
  get("sync-now").hidden = get("sync-clear").hidden = !syncDir;
  const sync = state.sync;
  text("sync-peers-note", !syncDir ? ""
    : sync?.error ? sync.error
    : sync ? (sync.peerCount > 0 ? `${plural(sync.peerCount, "peer device", "peer devices")} · ${money(sync.combined30dCost)} combined 30-day spend`
      : "Snapshot saved. Waiting for snapshots from other devices in this folder.")
    : "Ready to write device snapshot.");
  text("version", `Usage Harbor ${state.version ?? ""} · no account, no telemetry, MIT license`);
}

const CODEX_ERRORS = { "codex-missing": `Codex was not found on this ${/Mac/.test(navigator.platform) ? "Mac" : "computer"}.`,
  "codex-too-old": "Your Codex is too old to report its limits. Update Codex and check again.",
  timeout: "Codex did not answer in time.", "codex-error": "Codex could not report its limits.",
  "codex-no-account": "Codex did not identify this account, so its limits were not saved.",
  "codex-home-changed": "This folder changed or is unavailable. Turn checks off and enable them again after checking the folder.",
  "codex-account-changed": "This folder now reports a different account. Turn checks off and enable them again to check it." };

function accountDescription(home, sourceId, seat) {
  if (seat?.folderOnly) return "Account unknown. This reading is scoped to the folder.";
  if (seat) return [seat.email, seat.orgName, tierName(seat), capital(seat.role)].filter(Boolean).join(" · ");
  if (home.kind === "codex") return "The account shows after a Codex check.";
  if (home.kind === "claude") return "No account found in this folder.";
  return `Usage Harbor reads no account file for ${TOOL_NAMES[sourceId] ?? home.kind}, so no account shows here.`;
}

function accountRow(home) {
  const item = el("li");
  const body = el("div", "body");
  const sourceId = SESSION_SOURCES[home.kind];
  const title = el("p", null, `${TOOL_NAMES[sourceId] ?? home.kind} · ${homeName(home)}`);
  title.append(el("span", home.added ? "chip" : "chip off", home.added ? "Read" : "Not added"));
  const seat = home.seats[0];
  body.append(title, el("p", null, accountDescription(home, sourceId, seat)));
  const where = el("p");
  where.append(el("code", null, tilde(home.dir)));
  body.append(where);
  item.append(swatch(sourceId), body);
  if (home.kind === "codex" && !home.isDefault && home.added) {
    const button = el("button", "btn small", home.codexCheck ? "Stop checks" : "Check limits");
    button.type = "button";
    button.setAttribute("aria-label", `${home.codexCheck ? "Stop" : "Enable"} limit checks for the ${home.label} Codex folder`);
    button.dataset.key = "codex-check:" + home.id;
    body.append(el("p", "note", home.codexCheck ? "Limit checks are on for this folder. If the login changes, stop checks and enable them again. Codex may use a changed login before the app detects it." : "Enabling checks authorizes the account currently signed in to this folder. Codex may use its login and contact its service. If the login changes, stop checks and enable them again. Codex may use a changed login before the app detects it."));
    if (home.codexCheck && home.codexCheckStatus?.error) body.append(el("p", "error", CODEX_ERRORS[home.codexCheckStatus.error] ?? CODEX_ERRORS["codex-error"]));
    button.addEventListener("click", () => void act(button, () => harbor.setCodexFolderCheck(!home.codexCheck, home.id),
      home.codexCheck ? `Stopped limit checks for ${home.label}.` : `Enabled limit checks for ${home.label}.`).then(() => refocus(button.dataset.key)));
    item.append(button);
  }
  if (!home.added) {
    const add = el("button", "btn small", "Add");
    add.type = "button";
    add.setAttribute("aria-label", `Add the ${home.label} ${TOOL_NAMES[sourceId]} folder`);
    add.dataset.key = "home:" + home.id;
    add.addEventListener("click", () => void act(add, () => harbor.addHome(home.kind, home.id),
      `Added the ${home.label} folder. Its calls are grouped under that name.`).then(() => refocus(add.dataset.key, "add-folder")));
    item.append(add);
  }
  return item;
}

// The account check line. The 30 second tick redraws it too, so "answered … ago" keeps counting.
function renderCodexCheckState() {
  const check = state.codexCheck ?? {};
  let checkState = "Off. Codex limits come from its logs.";
  if (check.enabled && check.error) checkState = CODEX_ERRORS[check.error] ?? CODEX_ERRORS["codex-error"];
  else if (check.enabled) checkState = check.lastAt ? `Codex answered ${ago(check.lastAt)}.` : "Checking soon.";
  text("codex-check-state", checkState);
}

// Every Claude Code, Codex and Gemini CLI folder found, with the account it is signed in to. The email shows here and nowhere else.
// Redrawn only when the accounts change, so a refresh never takes keyboard focus off Add.
let accountsKey = null;
function renderAccounts() {
  const check = state.codexCheck ?? {};
  const accounts = state.accounts ?? [];
  const hasCodex = accounts.some(a => a.kind === "codex" && a.found)
    || (state.sources ?? []).some(s => s.id === "codex" && s.found);
  get("codex-check-rows").hidden = !hasCodex && !check.enabled;
  get("codex-check").checked = !!check.enabled;
  get("codex-check-every").value = state.settings?.codexCheckEvery ?? "auto";
  const autoMinutes = Number.isFinite(check.autoIntervalMs) && check.autoIntervalMs > 0 ? Math.round(check.autoIntervalMs / 60000) : null;
  text("codex-check-auto", autoMinutes ? `Auto (now: every ${autoMinutes} minutes)` : "Auto (5 to 60 minutes, faster near the limit)");
  const checksOn = Boolean(check.enabled) || accounts.some(a => a.kind === "codex" && a.codexCheck);
  get("codex-check-every").disabled = !checksOn;
  get("codex-check-now").disabled = !check.enabled;
  renderCodexCheckState();
  const key = JSON.stringify(accounts);
  if (key === accountsKey) return;
  accountsKey = key;
  get("account-list").replaceChildren(...accounts.map(accountRow));
  if (!accounts.length) get("account-list").append(el("li", "note", "No Claude Code, Codex or Gemini CLI folder was found on this computer."));
}

// The tools the main process takes extra folders for. Redrawn only when they change, so an open sheet keeps its choice.
function renderFolderTools() {
  const ids = state.folderSources ?? [];
  const select = get("folder-tool");
  const key = ids.map(id => id + "=" + TOOL_NAMES[id]).join();
  if (select.dataset.key === key) return;
  select.dataset.key = key;
  select.replaceChildren(...ids.map(id => {
    const option = el("option", null, TOOL_NAMES[id] ?? id);
    option.value = id;
    return option;
  }));
}

// Extra folders of one source, each with its own read summary when the last read found it.
function folderParts(source, sources, settings) {
  const extra = (settings.extraFolders ?? []).filter(f => f.source === source.id);
  const parts = [];
  if (extra.length) {
    const list = el("ul", "folders");
    list.append(...extra.map(folder => {
      const read = sources.find(s => s.id === source.id && s.account === folder.label);
      const item = el("li");
      const what = el("span");
      what.append(el("b", null, folder.label), " · ", el("code", null, tilde(folder.path)));
      if (read) what.append(el("span", read.error ? "error" : "muted", read.error ? ` · ${read.error}`
        : ` · ${plural(read.files ?? 0, "file", "files")} · ${plural(read.rows ?? 0, "call", "calls")}`));
      const remove = el("button", "btn small", "Remove");
      remove.type = "button";
      remove.setAttribute("aria-label", `Remove the ${folder.label} folder from ${source.name}`);
      remove.dataset.key = "folder:" + folder.id;
      remove.addEventListener("click", () => void act(remove, () => harbor.removeFolder(folder.id),
        `Stopped reading the ${folder.label} folder. Numbers already counted stay.`).then(() => refocus(remove.dataset.key, "add-folder")));
      item.append(what, remove);
      return item;
    }));
    parts.push(list);
  }
  // What each server holds of this tool. A server is removed as a whole, in Remote servers.
  const remote = sources.filter(s => s.id === source.id && s.server);
  if (remote.length) {
    const list = el("ul", "folders");
    list.append(...remote.map(read => {
      const item = el("li");
      const what = el("span");
      what.append(el("b", null, read.account), " · server", el("span", "muted", ` · ${plural(read.rows ?? 0, "call", "calls")}${read.lastAt ? " · latest " + ago(read.lastAt) : ""}`));
      item.append(what);
      return item;
    }));
    parts.push(list);
  }
  return parts;
}

// Numbered steps for a failed connection, each command in a block with its own Copy button. id keeps the blocks apart.
function stepItems(steps, id) {
  return steps.map((step, index) => {
    const item = el("li", null, step.text);
    if (step.command) item.append(codeBlock(`${id}-${index + 1}`, step.command, `Copy the command in step ${index + 1}`));
    return item;
  });
}

// One row per server with its last sync in plain words. Redrawn only when a row's words change, so a refresh never
// takes keyboard focus off its buttons. The time since the last sync counts up in place on the 30 s tick.
let serversKey = null;
function renderServers() {
  const pace = state.settings?.serverSyncEvery ?? "auto";
  const rows = (state.servers ?? []).map(server => ({ ...server,
    auto: pace === "auto" && server.autoSyncMinutes,
    chip: server.syncing ? "Syncing" : server.error ? "Problem" : server.empty ? "Connected" : server.lastAt ? "Synced" : "Waiting" }));
  const minutes = new Set(rows.map(server => server.autoSyncMinutes));
  const auto = minutes.size === 1 && minutes.values().next().value;
  get("server-sync-auto").textContent = auto ? `Auto (now: every ${auto} minutes)` : "Auto (5 or 30 minutes)";
  get("server-sync-every").value = pace;
  const key = JSON.stringify(rows);
  if (key === serversKey) return;
  serversKey = key;
  get("servers").replaceChildren(...rows.map(server => {
    const item = el("li");
    // Focus lands here once a test passes and the row appears.
    item.tabIndex = -1;
    item.dataset.key = "server:" + server.id;
    const body = el("div", "body");
    const title = el("p", null, server.host);
    const chip = el("span", server.chip === "Problem" ? "chip stop" : server.chip === "Synced" ? "chip" : "chip off", server.chip);
    title.append(chip);
    const line = el("p", null, server.lastAt ? null : "Not synced yet");
    if (server.lastAt) {
      const time = el("span", "ago", ago(server.lastAt));
      time.dataset.at = server.lastAt;
      line.append("Last sync ", time, ` · ${plural(server.files, "file", "files")} copied · ${plural(server.calls, "call", "calls")} in this range`);
    }
    body.append(title, line);
    if (server.auto) body.append(el("p", "note", `Auto (now: every ${server.auto} minutes)`));
    if (server.error) body.append(el("p", "error", server.error));
    else if (server.empty && !server.note) body.append(el("p", null, "No usage logs found on this server yet."));
    if (server.note) body.append(el("p", null, server.note));
    if (server.steps) {
      const list = el("ol", "steps");
      list.append(...stepItems(server.steps, "server-step-" + server.id));
      body.append(list);
    }
    const actions = el("span", "actions");
    const sync = el("button", "btn small", "Sync now");
    sync.type = "button";
    sync.disabled = server.syncing;
    sync.setAttribute("aria-label", `Sync ${server.host} now`);
    sync.dataset.key = "server-sync:" + server.id;
    sync.addEventListener("click", () => {
      // The chip turns at once. Main's change notice comes up to a second later.
      chip.className = "chip off";
      chip.textContent = "Syncing";
      void act(sync, () => harbor.syncServer(server.id), `The sync with ${server.host} ended. Its row shows the result.`)
        .then(() => refocus(sync.dataset.key, "server-host"));
    });
    const remove = el("button", "btn small", "Remove");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove the server ${server.host}`);
    remove.dataset.key = "server-remove:" + server.id;
    remove.addEventListener("click", () => void act(remove, () => harbor.removeServer(server.id),
      `Removed ${server.host} and deleted its copied logs. Numbers already counted stay.`).then(() => refocus(remove.dataset.key, "server-host")));
    actions.append(sync, remove);
    item.append(body, actions);
    return item;
  }));
}

// The bridge control's name says which folder it changes, as several folders each have one.
// Two default folders (a CLAUDE_CONFIG_DIR list) also get their path, so no two controls share a name.
const bridgeFolder = folder => !folder.isDefault ? folder.label
  : (state.statusline?.folders ?? []).filter(other => other.isDefault).length > 1 ? `default ${tilde(folder.dir)}` : "default";
const bridgeName = folder => folder.installed ? `Undo the limits line in the ${bridgeFolder(folder)} Claude Code folder`
  : `Show real limits from the ${bridgeFolder(folder)} Claude Code folder`;

// One control per Claude folder, each writing only that folder's settings. Redrawn only when a folder changes, so a
// refresh never takes keyboard focus off its button.
let bridgeKey = null;
function renderStatusline() {
  const line = state.statusline ?? {};
  const folders = line.folders ?? [];
  const key = JSON.stringify([folders, homeFolder()]);
  if (key !== bridgeKey) {
    bridgeKey = key;
    get("statusline-list").replaceChildren(...folders.map(folder => {
      const item = el("li");
      const body = el("div", "body");
      const title = el("p", null, `Claude Code · ${homeName(folder)}`);
      title.append(el("span", folder.installed ? "chip" : "chip off", folder.installed ? "On" : "Off"));
      const where = el("p");
      where.append(el("code", null, tilde(folder.dir)));
      body.append(title, where);
      if (folder.error) body.append(el("p", "error", tilde(folder.error)));
      else if (folder.installed && folder.previous) body.append(el("p", "note", "Your own statusline still runs first."));
      const button = el("button", folder.installed ? "btn small" : "btn small primary", folder.installed ? "Undo" : "Show real limits");
      button.type = "button";
      button.disabled = !folder.available && !folder.installed;
      button.setAttribute("aria-label", bridgeName(folder));
      button.dataset.key = "bridge:" + folder.id;
      const place = folder.isDefault ? "the default folder" : `the ${folder.label} folder`;
      button.addEventListener("click", () => void act(button, () => harbor.setStatusline(!folder.installed, folder.id), !folder.installed
        ? `Added the limits line to Claude Code in ${place}. Real numbers arrive the next time it runs.`
        : `Removed the limits line and any session warning from ${place}. Its statusline is back to how it was.`).then(() => refocus(button.dataset.key)));
      item.append(swatch("claude-code"), body, button);
      return item;
    }));
  }
  const on = folders.some(folder => folder.installed);
  const status = get("statusline-state");
  status.className = "note" + (on && line.note ? " c-amber" : "");
  // Without the bridge Claude limits come from the reading Claude Code saves, and only without one are they estimated.
  const unset = state.limits?.claude?.kind === "estimate" ? "Not installed. Plan limits for Claude are estimated from activity."
    : "Not installed. Claude limits come from the reading Claude Code saves, which can be a few minutes old.";
  // A session billed to an API key runs Claude Code without sharing limits, so running and sharing are told apart.
  status.textContent = !folders.length ? "Claude Code was not found on this computer."
    : !on ? unset
    : line.note ? `Installed. ${line.note}`
    : line.limitsSeenAt ? `Installed. Claude Code last shared its limits ${ago(line.limitsSeenAt)}.`
    : line.lastSeenAt ? `Installed. Claude Code last ran ${ago(line.lastSeenAt)} without sharing plan limits.`
    : "Installed. Limits appear after Claude Code next runs.";
}

let warningKey = null;
function renderSpendWarning() {
  const folders = state.statusline?.folders ?? [];
  const key = JSON.stringify(folders);
  if (key === warningKey) return;
  warningKey = key;
  const multipleDefaults = folders.filter(folder => folder.isDefault).length > 1;
  get("spend-warning-list").replaceChildren(...folders.map(folder => {
    const item = el("li");
    const body = el("div", "body");
    const warning = folder.warning ?? {};
    const place = `the ${bridgeFolder(folder)} Claude Code folder`;
    const suffix = multipleDefaults && folder.isDefault ? ` (${tilde(folder.dir)})` : "";
    const title = el("p", null, `Claude Code · ${homeName(folder)}${suffix}`);
    title.id = `spend-warning-folder-${folder.id}`;
    title.tabIndex = -1;
    const repair = warning.error && (warning.installed || warning.cleanupPending);
    title.append(el("span", repair ? "chip stop" : warning.installed ? "chip" : "chip off", repair ? "Needs repair" : warning.installed ? "On" : "Off"));
    const where = el("p");
    where.append(el("code", null, tilde(folder.dir)));
    body.append(title, where);
    const form = el("form");
    const label = el("label", null, "Warning amount in dollars ");
    const amount = el("input");
    amount.type = "number";
    amount.min = "0.01";
    amount.max = "1000000";
    amount.step = "0.01";
    amount.required = true;
    amount.value = folder.warning?.amount ?? "";
    amount.setAttribute("aria-label", `Warning amount in dollars for ${place}`);
    label.append(amount);
    const save = el("button", "btn small primary", folder.warning?.installed ? "Update" : "Turn on");
    save.type = "submit";
    save.setAttribute("aria-label", `${folder.warning?.installed ? "Update" : "Turn on"} the session warning for ${place}`);
    save.disabled = !folder.installed;
    form.append(label, save);
    form.addEventListener("submit", event => { event.preventDefault(); void act(save, () => harbor.setSpendWarning(true, folder.id, Number(amount.value)), "Session warning saved."); });
    if (!repair || warning.moved) body.append(form);
    if (folder.warning?.installed || folder.warning?.cleanupPending) {
      const undo = el("button", "btn small", folder.warning?.cleanupPending ? "Retry cleanup" : "Turn off");
      undo.type = "button";
      undo.setAttribute("aria-label", folder.warning?.cleanupPending ? `Retry cleanup of the session warning for ${place}` : `Turn off the session warning for ${place}`);
      undo.addEventListener("click", () => void act(undo, () => harbor.setSpendWarning(false, folder.id, null), "Session warning turned off."));
      body.append(undo);
    }
    if (warning.hasReadings) {
      const remove = el("button", "btn small", "Delete readings");
      remove.type = "button";
      remove.setAttribute("aria-label", `Delete session warning readings for ${place}`);
      remove.addEventListener("click", () => void act(remove, async () => {
        if (await harbor.deleteSpendWarningReadings(folder.id)) say("Session warning readings deleted.");
      }).then(() => refocus(null, title.id)));
      body.append(remove);
    }
    if (folder.warning?.error) body.append(el("p", "error", tilde(folder.warning.error)));
    item.append(body);
    return item;
  }));
}

const thresholdsOf = () => state.settings?.alertThresholds ?? [80, 95];
function renderThresholds() {
  const on = thresholdsOf();
  get("run-out-warning").value = ["off", "auto", "early"].includes(state.settings?.runOutWarning) ? state.settings.runOutWarning : "auto";
  for (const chip of document.querySelectorAll("[data-threshold]")) chip.setAttribute("aria-pressed", String(on.includes(Number(chip.dataset.threshold))));
  const line = state.statusline ?? {};
  // An estimate has no percent, so it cannot cross a mark. A cached or statusline reading can.
  const claude = line.available && !line.installed && state.limits?.claude?.kind === "estimate"
    ? " Claude Code alerts need a real reading. Show real Claude limits, above, gives one." : "";
  text("thresholds-note", (on.length ? `Alerts at ${on.map(n => n + "%").join(", ")} of any plan limit.` : "No threshold alerts. Pick a mark to get one.") + claude);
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
  // With nothing found the heading says so and what to do next, instead of claiming usage was counted.
  const none = !sources.some(s => s.found || s.reading);
  text("ob-title", none ? "No AI tool logs found yet." : "Your AI usage, already counted.");
  text("ob-lede", none ? "Usage Harbor reads the logs AI coding tools keep on this computer. Use one, such as Claude Code or Codex, and its calls show up here on their own. If a tool keeps its logs in another folder, add it under Sources and settings."
    : "Usage Harbor read the logs your AI tools keep on this computer. No keys were needed and nothing left this machine.");
  get("found").replaceChildren(...sources.map(s => foundItem(s.id, s.name,
    s.reading ? readingText(s) : s.found ? `${plural(s.files ?? 0, "log file", "log files")} · ${plural(s.rows ?? 0, "model call", "model calls")}` : "Not found on this computer",
    s.reading ? "Reading" : s.found ? "Done" : "Not found", !s.found)),
  foundItem("relay", "API keys through the relay", "Optional. Hard daily limits for scripts and apps that use an API key", "Set up later", true));
  const settings = state.settings ?? {};
  // Where the system cannot open apps at login the switch reads off and says why, as Settings does.
  get("ob-login").checked = !!settings.openAtLogin && settings.loginItemSupported !== false;
  get("ob-login").disabled = settings.loginItemSupported === false;
  get("ob-login-note").hidden = settings.loginItemSupported !== false;
  get("ob-tray").checked = !!settings.trayTitle;
  const line = state.statusline ?? {};
  get("ob-statusline-row").hidden = !line.available && !line.installed;
  get("ob-statusline").checked = !!line.installed;
}

// Events

window.addEventListener("hashchange", () => morph(() => route(true)));
for (const radio of document.querySelectorAll("[name=range]")) {
  radio.addEventListener("change", () => { range = Number(radio.value); shown = 50; void refresh(true); });
}
for (const id of ["models", "projects"]) {
  get(id + "-more").addEventListener("click", () => {
    if (!expanded.delete(id)) expanded.add(id);
    if (id === "models") renderModels(); else renderProjects();
  });
}
for (const [id, across, down] of [["chart", 1, 0], ["calendar", 7, 1], ["rhythm", 1, 24]]) {
  const chart = get(id);
  const line = get(id + "-readout");
  chart.addEventListener("mouseover", event => {
    const cell = event.target.closest("[data-label]");
    if (cell) pick(chart, [...chart.querySelectorAll("[data-label]")].indexOf(cell));
  });
  // The line is read aloud only while its chart has focus, so a refresh elsewhere stays quiet.
  chart.addEventListener("focus", () => line.setAttribute("aria-live", "polite"));
  chart.addEventListener("blur", () => line.removeAttribute("aria-live"));
  chart.addEventListener("keydown", event => {
    const step = { ArrowRight: across, ArrowLeft: -across, Home: -Infinity, End: Infinity, ...(down && { ArrowDown: down, ArrowUp: -down }) }[event.key];
    if (!step) return;
    event.preventDefault();
    pick(chart, Number(chart.dataset.at) + step)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
}
get("tool-chips").addEventListener("click", event => {
  const chip = event.target.closest("[data-tool]");
  if (chip) { tool = chip.dataset.tool; shown = 50; morph(renderActivity); }
});
get("app-chips").addEventListener("click", event => {
  const chip = event.target.closest("[data-app]");
  if (chip) { app = chip.dataset.app; shown = 50; morph(renderSessions); }
});
get("session-search").addEventListener("input", () => { shown = 50; renderSessions(); });
get("more-sessions").addEventListener("click", () => {
  const before = shown;
  shown += 50;
  renderSessions();
  const row = get("sessions").children[before];
  (row?.querySelector?.("button") ?? row?.children?.[0]?.children?.[0])?.focus();
});

// The button says Copied in place, then turns back, as copy buttons do elsewhere. The status line tells a screen reader.
// The selection stays in place, so the shortcut copies it.
const copyFailed = () => `Copy did not work. Select the text and press ${/Mac/.test(navigator.platform) ? "Command+C" : "Ctrl+C"}.`;

function copied(button) {
  say("Copied.");
  button.textContent = "Copied";
  button.classList.add("copied");
  clearTimeout(button.copiedTimer);
  button.copiedTimer = setTimeout(() => {
    button.textContent = "Copy";
    button.classList.remove("copied");
    if (get("status").textContent === "Copied.") say("");
  }, 1500);
}

// One listener for every Copy button, so buttons drawn later, as on Suggestions, copy too.
document.addEventListener("click", event => {
  const button = event.target.closest("[data-copy]");
  if (!button) return;
  const source = get(button.dataset.copy);
  // An address field copies its value and the snippet its text, both through the selection.
  if (source.select) { source.focus(); source.select(); } else getSelection().selectAllChildren(source);
  const filled = !!(source.value ?? source.textContent);
  if (filled && !document.execCommand("copy")) return say(copyFailed(), true);
  if (filled) copied(button);
  getSelection().removeAllRanges();
  button.focus();
});
// The window never navigates, so allowed documentation links open in the browser through main.
document.addEventListener("click", event => {
  const link = event.target.closest("a[data-source]");
  if (!link) return;
  event.preventDefault();
  harbor.openSource(link.getAttribute("href")).catch(error => say(errorText(error), true));
});
for (const radio of document.querySelectorAll("[name=shell]")) radio.addEventListener("change", () => { shell = radio.value; renderBudgets(); renderSwitch(); });
// The switch waits for a network, so main is never asked to share on none. It stays live while on, so it can be turned off.
function phoneReady() {
  const waiting = !state?.phone && !get("phone-interface").value;
  get("phone-view").disabled = waiting;
  text("phone-link", state?.phone?.url ?? (waiting ? "Choose a network first." : "Phone view is off."));
}
get("phone-interface").addEventListener("change", phoneReady);
get("phone-view").addEventListener("change", event => {
  void act(null, () => harbor.setPhoneView(event.target.checked, get("phone-interface").value));
});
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

get("import-now").addEventListener("click", event => void act(event.currentTarget, () => harbor.importNow(), "Logs updated just now."));
get("compare-model-search").addEventListener("input", () => renderCompareCatalog(state?.settings ?? {}, ""));
get("compare-model-picker").addEventListener("change", () => renderCompareModelAdd(state?.settings ?? {}));
get("compare-model-add").addEventListener("click", event => {
  const model = get("compare-model-picker").value;
  if (!model || event.currentTarget.disabled) return;
  void setCompareModels(event.currentTarget, { add: model }, `Added ${model} to the comparison.`,
    () => get("compare-model-picker").focus());
});
get("auto-prices").addEventListener("change", event => void act(null, () => harbor.setSetting("autoPrices", event.target.checked),
  event.target.checked ? "Prices update once a day." : "Prices stay as they are until you update them."));
get("update-prices").addEventListener("click", event => void act(event.currentTarget, () => harbor.updatePrices(), "Prices updated."));
// New prices change each row's price and the plan's cost, so the next draw works the suggestions out again.
get("suggest-update-prices").addEventListener("click", event => void act(event.currentTarget, async () => { await harbor.updatePrices(); suggestedAt = 0; },
  "Prices updated."));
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
get("open-at-login").addEventListener("change", event => void act(null, () => harbor.setSetting("openAtLogin", event.target.checked),
  event.target.checked ? "Usage Harbor opens when you log in." : "Usage Harbor no longer opens when you log in."));
get("provider-status").addEventListener("change", event => void act(null, () => harbor.setSetting("providerStatus", event.target.checked),
  event.target.checked ? "Provider status checks are on." : "Provider status checks are off."));
get("check-updates").addEventListener("change", event => {
  event.target.setAttribute?.("aria-checked", String(event.target.checked));
  void act(null, () => harbor.setSetting("checkUpdates", event.target.checked),
    event.target.checked ? "Usage Harbor looks for updates now, every hour and when the computer wakes." : "Usage Harbor no longer looks for updates.");
});
get("open-release").addEventListener("click", event => void act(event.currentTarget, () => harbor.openRelease()));
get("open-release-notes").addEventListener("click", event => void act(event.currentTarget, () => harbor.openReleaseNotes()));
// Progress and any failure show in the banner itself, so the status line stays quiet.
get("install-update").addEventListener("click", () => void harbor.installUpdate().catch(() => {}).finally(refresh));
for (const id of ["survey-answer", "settings-survey"]) get(id).addEventListener("click", event => void act(event.currentTarget, () => harbor.openSurvey()));
function focusCurrentHeading() {
  const view = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "overview";
  const heading = get("view-" + view)?.querySelector("h1");
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}
get("whats-new-dismiss").addEventListener("click", event => void act(event.currentTarget, () => harbor.setSetting("whatsNewSeen", "2.3.0"))
  .then(() => { if (get("whats-new").hidden) focusCurrentHeading(); }));
get("whats-new-warning-off").addEventListener("click", event => void act(event.currentTarget, () => harbor.setSetting("runOutWarning", "off"))
  .then(() => {
    if (!get("whats-new-warning").hidden) return;
    if (!get("whats-new").hidden) get("whats-new-dismiss").focus({ preventScroll: true });
    else focusCurrentHeading();
  }));
function newFeatureAvailable(id) {
  const target = document.getElementById(id);
  if (!target || target.disabled) return false;
  if (id === "account-list") return !!document.getElementById("codex-check") && (state.accounts ?? []).some(a => a.kind === "codex" && a.found && a.added);
  if (id === "phone-interface") return !state.phone && (state.phoneInterfaces ?? []).length > 0;
  return !target.checked;
}
function showSettings() {
  if (location.hash !== "#settings") history.pushState(null, "", "#settings");
  route(false);
}
function openNewFeature(id) {
  if (!newFeatureAvailable(id)) return;
  const target = document.getElementById(id);
  if (["provider-status", "digest-auto"].includes(id)) return target.click();
  showSettings();
  target.scrollIntoView({ block: "center" });
  if (id === "account-list") target.tabIndex = -1;
  target.focus({ preventScroll: true });
  if (id === "phone-interface" && target.showPicker) target.showPicker();
}
for (const button of document.querySelectorAll("[data-new-target]")) button.addEventListener("click", () => openNewFeature(button.dataset.newTarget));
function openNewPrerequisite() {
  showSettings();
  const target = (state.accounts ?? []).some(a => a.kind === "codex" && a.found) ? "account-list" : "add-folder";
  if (target === "add-folder") return openFolderSheet("codex");
  const control = document.getElementById(target);
  control.scrollIntoView({ block: "center" });
  control.tabIndex = -1;
  control.focus({ preventScroll: true });
}
get("new-account-prerequisite").addEventListener("click", openNewPrerequisite);
get("unpriced-link").addEventListener("click", event => {
  event.preventDefault();
  showSettings();
  const target = get("prices-card");
  target.scrollIntoView({ block: "center" });
  target.tabIndex = -1;
  target.focus({ preventScroll: true });
});
get("survey-later").addEventListener("click", event => void act(event.currentTarget, () => harbor.setSetting("surveyDismissed", true))
  .then(() => { if (get("survey").hidden) focusCurrentHeading(); }));
get("run-out-warning").addEventListener("change", event => void act(null, () => harbor.setSetting("runOutWarning", event.target.value), "Run-out warning saved."));
for (const chip of document.querySelectorAll("[data-threshold]")) {
  chip.addEventListener("click", () => {
    const value = Number(chip.dataset.threshold);
    const current = thresholdsOf();
    const next = current.includes(value) ? current.filter(n => n !== value) : [...current, value].sort((a, b) => a - b);
    void act(chip, () => harbor.setThresholds(next), next.length ? `Alerts at ${next.map(n => n + "%").join(", ")}.` : "Threshold alerts are off.");
  });
}
get("window-switch").addEventListener("change", event => {
  if (event.target?.name === "window") { windowPick = event.target.value; morph(renderWindowUse); }
});
function openFolderSheet(source) {
  const sheet = get("folder-sheet");
  const picker = get("folder-tool");
  if (state?.folderSources?.includes(source)) {
    const previous = picker.value;
    picker.value = source;
    sheet.addEventListener("close", () => {
      if (state?.folderSources?.includes(previous)) picker.value = previous;
    }, { once: true });
  }
  text("folder-error", "");
  openSheet(sheet, picker);
}
get("add-folder").addEventListener("click", () => openFolderSheet());
get("unavailable-sources-toggle").addEventListener("click", event => {
  const list = get("unavailable-sources-list");
  list.hidden = !list.hidden;
  event.currentTarget.setAttribute("aria-expanded", String(!list.hidden));
});
get("folder-form").addEventListener("submit", async event => {
  event.preventDefault();
  const button = event.submitter;
  const source = get("folder-tool").value;
  const label = get("folder-label").value.trim();
  button.disabled = true;
  try {
    // Closing the folder picker adds nothing, so the sheet stays open and nothing is reported.
    if (await harbor.addFolder(source, label)) {
      get("folder-sheet").close();
      get("folder-form").reset();
      say(`Added the ${label} folder to ${TOOL_NAMES[source]}.`);
    }
  } catch (error) {
    text("folder-error", errorText(error));
  } finally {
    button.disabled = false;
  }
});
// The key file chosen for the next test. Only its name shows, the path goes back to main with the test.
let serverKey = null;
function showServerKey(key) {
  serverKey = key;
  text("server-key-name", key ? key.split(/[\\/]/).pop() : "None chosen");
  get("server-key-clear").hidden = !key;
}
function showServerSteps(steps) {
  get("server-steps").replaceChildren(...stepItems(steps ?? [], "server-step"));
  get("server-steps").hidden = !steps?.length;
}
// True while a test runs, so typing cannot turn Test connection back on and start a second test.
let serverTesting = false;
get("server-host").addEventListener("input", event => { get("server-add").disabled = serverTesting || !event.target.value.trim(); });
get("server-key").addEventListener("click", async () => {
  try {
    const key = await harbor.chooseKeyFile();
    if (key) showServerKey(key);
  } catch (error) {
    text("server-error", errorText(error));
  }
});
get("server-key-clear").addEventListener("click", () => {
  showServerKey(null);
  get("server-key").focus();
});
get("server-setup-toggle").addEventListener("click", event => {
  const open = event.currentTarget.getAttribute("aria-expanded") !== "true";
  event.currentTarget.setAttribute("aria-expanded", String(open));
  event.currentTarget.textContent = open ? "Hide setup steps" : "Show setup steps";
  get("server-setup").hidden = !open;
});
// The server is saved only when the test passes. A failed test saves nothing and shows the steps for its failure.
get("server-form").addEventListener("submit", async event => {
  event.preventDefault();
  const button = get("server-add");
  const host = get("server-host").value.trim();
  // The last result stays, marked busy, until this one replaces it, so the card does not shrink and grow back.
  for (const id of ["server-error", "server-steps"]) get(id).setAttribute("aria-busy", "true");
  button.disabled = true;
  serverTesting = true;
  button.textContent = "Testing…";
  say(`Testing the connection to ${host}…`);
  let added = null;
  try {
    const result = await harbor.addServer(host, serverKey);
    text("server-error", result.error ?? "");
    showServerSteps(result.steps);
    if (result.error) {
      say("");
    } else {
      added = result.id;
      // A host typed while the test ran is the next one to add, so it stays.
      if (get("server-host").value.trim() === host) {
        get("server-form").reset();
        showServerKey(null);
      }
      say(`Added ${host}. The first sync is running.`);
    }
  } catch (error) {
    text("server-error", errorText(error));
    showServerSteps(null);
    say("");
  }
  for (const id of ["server-error", "server-steps"]) get(id).removeAttribute("aria-busy");
  serverTesting = false;
  button.textContent = "Test connection";
  button.disabled = !get("server-host").value.trim();
  await refresh();
  if (added) document.querySelector(`[data-key="server:${CSS.escape(added)}"]`)?.focus();
  else button.focus();
});
get("switch-open").addEventListener("click", () => {
  switchOpen = !switchOpen;
  renderSwitch();
});
get("switch-to").addEventListener("change", event => {
  switchTo = event.target.value;
  // Dashed for one style pass, so the route draws again toward the folder just picked.
  get("switch-flow").className = "flow phase-open";
  void get("switch-flow").offsetWidth;
  switchFlow = "picked";
  renderSwitch();
});
get("switch-from").addEventListener("change", event => {
  switchFrom = event.target.value;
  renderSwitch();
});
for (const radio of document.querySelectorAll("[name=switch-shell]")) radio.addEventListener("change", () => { shell = radio.value; renderSwitch(); renderBudgets(); });
// Only on the person's click: the file is copied, never moved, and the result is said in place.
get("switch-copy").addEventListener("click", async event => {
  const button = event.currentTarget;
  const key = switchAsk?.key;
  const { toolName, ...input } = switchNow;
  let copied = false;
  let note;
  button.disabled = true;
  try {
    const result = await harbor.copySession(input);
    copied = Boolean(result.copied);
    const done = result.same ? `The session file at ${result.copied} is already up to date.`
      : result.updated ? `Added the newer turns to the session file at ${result.copied}.` : `Copied the session file to ${result.copied}.`;
    note = switchProse(copied ? done : result.error, toolName);
  } catch (error) {
    note = switchProse(errorText(error), toolName);
  }
  button.disabled = false;
  // The token travels only now, after the copy resolved, and only if it went through. The card may show other folders
  // or a newer session by then, and the result of this copy is then said but not kept on the card.
  if (switchAsk?.key === key && switchAsk.result?.session?.id === input.sessionId) {
    switchCopied = note;
    switchFlow = copied ? "done" : "fail";
    renderSwitch();
  }
  say(note, !copied);
});
get("codex-check").addEventListener("change", event => void act(null, () => harbor.setSetting("codexCheck", event.target.checked),
  event.target.checked ? "The Codex check is on." : "The Codex check is off."));
get("server-sync-every").addEventListener("change", event => void act(null, () => harbor.setSetting("serverSyncEvery", event.target.value)));
get("codex-check-every").addEventListener("change", event => void act(null, () => harbor.setSetting("codexCheckEvery", event.target.value),
  "Check frequency saved."));
get("codex-check-now").addEventListener("click", event => void act(event.currentTarget, async () => {
  const check = await harbor.checkCodexNow();
  say(check?.throttledUntil ? `Please wait until ${new Date(check.throttledUntil).toLocaleTimeString()} to check again.`
    : check?.error ? CODEX_ERRORS[check.error] ?? CODEX_ERRORS["codex-error"] : "Codex limits updated.", !!check?.error);
}));
get("plan-accounts-toggle").addEventListener("click", () => {
  const accounts = state.planAccounts ?? [];
  const current = planAccountsOpen ?? accounts.some(a => a.monthly != null);
  planAccountsOpen = !current;
  renderPlanAccounts();
});
get("advice-level").addEventListener("change", event => void act(null, async () => { await harbor.setSetting("adviceLevel", event.target.value); suggestedAt = 0; }, "Advice level saved."));
get("tray-title").addEventListener("change", event => void act(null, () => harbor.setSetting("trayTitle", event.target.checked),
  event.target.checked ? "Today's spend shows in the menu bar." : "Today's spend no longer shows in the menu bar."));
for (const radio of document.querySelectorAll("[name=tray-title-mode]")) {
  radio.addEventListener("change", () => void act(null, () => harbor.setSetting("trayTitleMode", radio.value),
    radio.value === "off" ? "Menu bar readout is off." : `Menu bar shows ${radio.value === "both" ? "cost and limit %" : radio.value}.`));
}
get("check-updates-now").addEventListener("click", event => void act(event.currentTarget, async () => {
  const res = await harbor.checkUpdatesNow();
  if (res?.error) throw new Error(res.error);
  say(res?.update ? `Usage Harbor ${res.update.version} is out.` : "You are running the latest version.");
}));
get("window-use-toggle").addEventListener("click", () => { windowUseOpen = !windowUseOpen; renderWindowUse(); });
get("relay-details-toggle").addEventListener("click", () => {
  const relay = state.relay ?? {};
  const paused = !!state.settings?.relayPaused;
  const hasRelayUse = (state.budgets ?? []).length > 0 || (relay.recent ?? []).length > 0;
  const current = relayDetailsOpen ?? (!paused && hasRelayUse);
  relayDetailsOpen = !current;
  renderBudgets();
});
async function openExportSheet() {
  text("export-preview", "Preparing anonymized summary…");
  openSheet(get("export-sheet"), get("export-title"));
  try {
    const res = await harbor.exportSummary("markdown", range, false);
    text("export-preview", res?.text ?? "");
  } catch (error) {
    text("export-preview", errorText(error));
  }
}
get("export-summary-btn").addEventListener("click", () => void openExportSheet());
get("settings-export-weekly").addEventListener("click", event => void act(event.currentTarget, async () => {
  const file = await harbor.exportWeeklyDigest();
  if (file) say(`Saved weekly digest to ${tilde(file)}.`);
}));
get("digest-auto").addEventListener("change", event => void act(null, () => harbor.setDigestAuto(event.target.checked)));
get("settings-export-summary").addEventListener("click", () => void openExportSheet());
get("export-copy-md").addEventListener("click", event => {
  const button = event.currentTarget;
  const source = get("export-preview");
  getSelection().selectAllChildren(source);
  const ok = !!source.textContent && document.execCommand("copy");
  getSelection().removeAllRanges();
  if (ok) say("Copied anonymized summary.");
  else say(copyFailed(), true);
  button.focus();
});
for (const [id, format] of [["export-save-md", "markdown"], ["export-save-json", "json"]]) {
  get(id).addEventListener("click", event => void act(event.currentTarget, async () => {
    const res = await harbor.exportSummary(format, range, true);
    if (res?.filePath) say(`Saved summary to ${tilde(res.filePath)}.`);
  }));
}
get("sync-choose").addEventListener("click", event => void act(event.currentTarget, async () => {
  const res = await harbor.setSyncFolder("__pick__");
  if (res?.syncFolder) say(`Syncing device snapshots in ${tilde(res.syncFolder)}.`);
}));
get("sync-now").addEventListener("click", event => void act(event.currentTarget, () => harbor.syncFolderNow(), "Synced device snapshots."));
get("sync-clear").addEventListener("click", event => void act(event.currentTarget, () => harbor.setSyncFolder(null), "Stopped local folder sync."));
// A theme switch repaints in one frame: colour fades are off from the click until the new scheme has painted.
const themeSwitch = () => {
  document.documentElement.classList.add("theme-switch");
  requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove("theme-switch")));
};
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", themeSwitch);
for (const radio of document.querySelectorAll("[name=theme]")) radio.addEventListener("change", () => {
  document.documentElement.classList.add("theme-switch");
  void act(null, () => harbor.setSetting("theme", radio.value),
    radio.value === "system" ? "Appearance follows the system." : `Appearance is ${radio.value}.`).then(themeSwitch);
});
// A closed save dialog writes nothing, so it clears the line instead of naming a file.
get("export-csv").addEventListener("click", event => void act(event.currentTarget, async () => {
  const file = await harbor.exportCsv();
  say(file ? `Saved your usage to ${tilde(file)}.` : "");
}));
get("show-folder").addEventListener("click", event => void act(event.currentTarget, () => harbor.showDataFolder(), "Opened the data folder."));
get("show-error-log").addEventListener("click", event => void act(event.currentTarget, () => harbor.showErrorLog(), "Showed the error log in its folder."));
// Both buttons hide once the log is gone, so focus goes to the button before them.
get("delete-error-log").addEventListener("click", event => void act(event.currentTarget, () => harbor.deleteErrorLog(), "Deleted the error log and its older copy.")
  .then(() => refocus(null, "show-folder")));

get("ob-login").addEventListener("change", event => void act(null, () => harbor.setSetting("openAtLogin", event.target.checked)));
get("ob-tray").addEventListener("change", event => void act(null, () => harbor.setSetting("trayTitle", event.target.checked)));
get("ob-statusline").addEventListener("change", event => void act(null, () => harbor.setStatusline(event.target.checked, state.statusline?.id)));
get("finish").addEventListener("click", event => {
  history.replaceState(null, "", "#overview");
  route(false);
  // The Finish button hides with the first-run page, so focus lands on the Overview heading once the page shows.
  void act(event.currentTarget, () => harbor.finishOnboarding()).then(() => { if (!state.firstRun) route(true); });
});

harbor.onChange(refresh);
setInterval(() => {
  if (!state || state.firstRun) return;
  renderStatus();
  renderCodexCheckState();
  for (const time of get("servers").querySelectorAll(".ago")) time.textContent = ago(time.dataset.at);
}, 30000);
route(false);
void refresh();
