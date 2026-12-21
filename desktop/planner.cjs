"use strict";

// The project planner's cards as pure functions over plain rows. Call rows are what the ledger stores (source, model,
// project, session, agent, input, cached, cacheWrite, cacheWrite1h, output, cost, at). Limit readings are limit_history
// rows (source, name, usedPercent, resetsAt, at). Pass default account rows only, because limits describe that account.
// prices is the catalog's models map in USD per 1M tokens. Money is at API prices. Nothing here judges the work itself.
// Each card is { id, title, lines, tone } with tone ok, amber or quiet, or null when the data is too thin to say anything.
const { lookup, costOf } = require("./pricing.cjs");
const { ROLES, WORK, NOTES, role, sessionLine, startLine, agentLine, defaultsLine, spawnText, pinsLine } = require("./roles.cjs");
const { limitName } = require("./alerts.cjs");
const { SOURCES, LIMIT_SOURCES } = require("./sources.cjs");

const MINUTE = 60000;
const QUARTER = 15 * MINUTE;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PLAN_DAYS = 30;
// Limit source to the call source it meters, and display names, as in ledger.cjs and app.js.
const TOOL_NAMES = {
  ...Object.fromEntries(SOURCES.map(s => [s.id, s.name])),
  "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", gemini: "Gemini CLI", copilot: "Copilot CLI",
  cline: "Cline, Roo Code, Kilo Code", qwen: "Qwen Code", relay: "API via relay",
};
// A reset time drifts by seconds between readings, so reset times within an hour are one window, as in alerts.cjs.
const SAME_WINDOW = HOUR;
// Limit use tracks cost when a single points per dollar figure explains each day's rise to within this share.
const MAX_SPREAD = 0.35;
const NEEDS = "Usage Harbor needs a few hours of use with limit readings to compare plans.";

const sum = (list, of) => list.reduce((total, item) => total + of(item), 0);
const median = list => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) / 2)];
const usd = value => value >= 10 ? `$${Math.round(value)}` : `$${value.toFixed(2)}`;
const percent = share => `${Math.round(share * 100)}%`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const capital = text => text[0].toUpperCase() + text.slice(1);

function hrs(hours) {
  if (hours < 1) return "under 1 hour";
  const n = hours < 10 ? Math.round(hours * 2) / 2 : Math.round(hours);
  return `about ${plural(n, "hour")}`;
}

// zone holds timeZone and locale. Main passes the window's locale, so times read as they do in the rest of the app.
function clock(ms, zone, options) {
  return new Intl.DateTimeFormat(zone.locale, { timeZone: zone.timeZone, ...options }).format(ms);
}
const dayHour = (ms, zone) => clock(ms, zone, { weekday: "long", hour: "numeric" });
// Six days or more ahead a weekday alone could name two dates, as with Copilot's monthly reset, so the date joins it.
const far = (ms, now) => ms - now >= 6 * DAY ? { month: "long", day: "numeric" } : {};
const resetsText = (ms, now, zone) => ms - now < DAY ? `at ${clock(ms, zone, { hour: "numeric", minute: "2-digit" })}`
  : clock(ms, zone, { weekday: "long", hour: "numeric", ...far(ms, now) });
// Suggestions name a reset to the minute, as the limit bars beside them do, so a prompt never rounds 8:05 down to 8.
const exactAt = (ms, now, zone) => clock(ms, zone, ms - now < DAY ? { hour: "numeric", minute: "2-digit" }
  : { weekday: "long", hour: "numeric", minute: "2-digit", ...far(ms, now) });
const resetsExact = (ms, now, zone) => `${ms - now < DAY ? "at " : ""}${exactAt(ms, now, zone)}`;

// Local minus UTC in ms at one moment. One offset serves a whole range, so days sit an hour off across a clock change.
function zoneOffset(timeZone, ms) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric" }).formatToParts(ms);
  const get = type => Number(parts.find(part => part.type === type).value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute")) - Math.floor(ms / MINUTE) * MINUTE;
}

// How many of a time-sorted list fall at or before t.
function upTo(list, t) {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle].t <= t) low = middle + 1; else high = middle;
  }
  return low;
}

// The rows from one span that pass keep, with a parsed time, oldest first. Every card reads the same two arrays, so
// each array is parsed and sorted once and kept while the array lives. Treat the arrays as read only. A changed
// length is read again.
const parsed = new WeakMap();
function timed(rows, from, now, keep) {
  let known = parsed.get(rows);
  if (known?.size !== rows.length) {
    const all = rows.map(row => ({ t: Date.parse(row.at), row })).filter(({ t }) => Number.isFinite(t)).sort((a, b) => a.t - b.t);
    parsed.set(rows, known = { size: rows.length, all });
  }
  const out = [];
  for (let i = upTo(known.all, from - 1); i < known.all.length && known.all[i].t <= now; i++) if (keep(known.all[i].row)) out.push(known.all[i]);
  return out;
}

const activeHours = rows => new Set(rows.map(({ t }) => Math.floor(t / QUARTER))).size / 4;
// A window's length from its name ("5 hour", "weekly", Copilot's monthly "premium requests"). An unknown name never expires.
const windowMs = name => name === "weekly" ? 7 * DAY : name === "premium requests" ? 31 * DAY : parseFloat(name) * HOUR || Infinity;
const sameWindow = (a, b) => a.resetsAt === b.resetsAt || Math.abs(Date.parse(a.resetsAt) - Date.parse(b.resetsAt)) < SAME_WINDOW;

// Planner open question 1: does limit use track API-equivalent cost? Per limit source and window name over the last
// 14 days: the rise in percent between readings of one window instance, the cost and active hours inside those spans,
// points per dollar (k), points per active hour (perHour), and spread, the share of the rise that k fails to explain
// day by day. tracks is false when the link is weak, and the cards then pace by perHour.
function costLink(calls, readings, { now = Date.now() } = {}) {
  const from = now - 14 * DAY;
  const link = {};
  for (const [source, tool] of Object.entries(LIMIT_SOURCES)) {
    const rows = timed(calls, from, now, call => call.source === tool);
    // Running cost and distinct quarter hours, so any span between two readings is two lookups.
    const cost = [0];
    const quarters = [0];
    rows.forEach(({ t, row }, i) => {
      cost.push(cost[i] + (row.cost ?? 0));
      quarters.push(quarters[i] + (i && Math.floor(t / QUARTER) === Math.floor(rows[i - 1].t / QUARTER) ? 0 : 1));
    });
    const windows = new Map();
    for (const reading of timed(readings, from, now, reading => reading.source === source && reading.usedPercent != null)) {
      (windows.get(reading.row.name) ?? windows.set(reading.row.name, []).get(reading.row.name)).push(reading);
    }
    link[source] = {};
    for (const [name, list] of windows) {
      const days = new Map();
      for (let i = 1; i < list.length; i++) {
        const before = list[i - 1];
        const after = list[i];
        // A drop is a reset, and a new reset time is a new window.
        if (!sameWindow(before.row, after.row) || after.row.usedPercent < before.row.usedPercent) continue;
        const low = upTo(rows, before.t);
        const high = upTo(rows, after.t);
        const day = Math.floor(after.t / DAY);
        const total = days.get(day) ?? days.set(day, { rise: 0, cost: 0, hours: 0 }).get(day);
        total.rise += after.row.usedPercent - before.row.usedPercent;
        total.cost += cost[high] - cost[low];
        total.hours += (quarters[high] - quarters[low]) / 4;
      }
      const spans = [...days.values()];
      const total = { rise: sum(spans, day => day.rise), cost: sum(spans, day => day.cost), hours: sum(spans, day => day.hours) };
      const k = total.cost > 0 ? total.rise / total.cost : null;
      const spread = k !== null && total.rise > 0 ? sum(spans, day => Math.abs(day.rise - k * day.cost)) / total.rise : null;
      link[source][name] = { ...total, k, perHour: total.hours > 0 ? total.rise / total.hours : null, spread,
        tracks: spread !== null && spans.length >= 3 && spread <= MAX_SPREAD };
    }
  }
  return link;
}

// Each limit source's live windows with the hours of work they can still carry, for one project or for all (null).
function plans({ calls, readings, project = null, now = Date.now() }) {
  const link = costLink(calls, readings, { now });
  return Object.entries(LIMIT_SOURCES).map(([source, tool]) => {
    const rows = timed(calls, now - 14 * DAY, now, call => call.source === tool);
    const mine = project === null ? rows : rows.filter(({ row }) => row.project === project);
    const projectHours = activeHours(mine);
    // Under 2 active hours here is too little to pace by, so the tool's pace across all projects stands in.
    const paced = project !== null && projectHours >= 2 ? mine : rows;
    const rate = paced.length ? sum(paced, ({ row }) => row.cost ?? 0) / activeHours(paced) : 0;
    const lastCall = rows.at(-1)?.t ?? -Infinity;
    const latest = new Map();
    for (const reading of timed(readings, 0, now, reading => reading.source === source)) latest.set(reading.row.name, reading);
    // A reading older than its window is over even without a reset time.
    const windows = [...latest.values()].filter(({ t, row }) => row.usedPercent != null && !(row.resetsAt && Date.parse(row.resetsAt) <= now)
      && now - t <= windowMs(row.name))
      .map(({ t, row }) => {
        const pace = link[source][row.name];
        let burn = null;
        let byCost = false;
        if (pace && pace.hours >= 4 && pace.rise >= 10) {
          byCost = pace.tracks && rate > 0;
          burn = byCost ? rate * pace.k : pace.perHour;
        }
        const hours = burn > 0 ? Math.max(0, 100 - row.usedPercent) / burn : null;
        const resets = row.resetsAt ? Date.parse(row.resetsAt) : null;
        const stale = now - t > 30 * MINUTE && lastCall > t;
        // When the window changes with no new row: it resets, outlives its reading, or turns stale after a later call.
        const changes = Math.min(resets ?? Infinity, t + windowMs(row.name), !stale && lastCall > t ? t + 30 * MINUTE : Infinity);
        return { name: row.name, usedPercent: row.usedPercent, resets, hours, byCost, stale, changes,
          lasts: hours !== null && resets !== null && (resets - now) / HOUR < hours };
      });
    // The window that fills first binds. One that outlasts its own reset cannot stop the work.
    const withPace = windows.filter(window => window.hours !== null);
    const open = withPace.filter(window => !window.lasts);
    const binding = (open.length ? open : withPace).reduce((best, window) => !best || window.hours < best.hours ? window : best, null);
    return { source, tool, name: TOOL_NAMES[tool], windows, binding, hours: binding ? (binding.lasts ? Infinity : binding.hours) : null,
      stale: windows.some(window => window.stale), full: windows.some(window => window.usedPercent >= 95),
      own: Boolean(binding?.byCost) && paced === mine && project !== null, used: project === null || mine.length > 0,
      activeHours: activeHours(rows), pace: link[source] };
  });
}

// Card 1. Which plan has the most room for the next long task. pick is the limit source, or null when none qualifies.
function planHeadroom(opts) {
  const { calls, project = null, now = Date.now() } = opts;
  const all = plans(opts);
  const ranked = all.filter(plan => plan.binding && !plan.stale).sort((a, b) => a.hours === b.hours ? 0 : b.hours > a.hours ? 1 : -1);
  if (!ranked.length) return null;
  const open = ranked.filter(plan => !plan.full);
  // A tool never used in this project is the pick only when every used one is near full.
  const roomy = open.filter(plan => plan.used && plan.hours >= 1);
  const [pick, next] = roomy.length ? roomy : open;
  const pace = plan => plan.own ? "at this project's pace" : "at your usual pace";
  const where = project === null ? "your next long task" : `a long task in ${project}`;
  const lines = [];
  if (!pick) lines.push("No plan is the pick. Every plan with a limit reading is at 95% or more.");
  else {
    const room = pick.binding.lasts ? `Its ${limitName(pick.binding.name)} limit lasts until it resets.`
      : `${capital(hrs(pick.hours))} of work ${pace(pick)} before its ${limitName(pick.binding.name)} limit.`;
    // Within 20 percent of each other is a tie.
    lines.push(next && next.hours >= pick.hours * 0.8 ? `For ${where}, ${pick.name} and ${next.name} both have room. ${pick.name}: ${room}`
      : `For ${where}, ${pick.name} has the most room. ${room}`);
  }
  for (const plan of ranked) {
    if (plan === pick) continue;
    const { binding } = plan;
    const resets = binding.resets === null ? "" : ` Resets ${resetsText(binding.resets, now, opts)}.`;
    lines.push(binding.lasts ? `${plan.name}: its ${limitName(binding.name)} window lasts until it resets.${resets}`
      : `${plan.name}: ${hrs(plan.hours)} ${pace(plan)} before its ${limitName(binding.name)} window fills.${resets}`);
  }
  for (const plan of all) if (plan.stale) lines.push(`${plan.name}: its limit reading is over 30 minutes old, so it is not ranked.`);
  if (ranked.some(plan => !plan.binding.byCost)) lines.push("Limit use did not follow cost closely, so pace here is limit percent per active hour.");
  lines.push("Pace from the last 14 days. Each provider counts its limit in its own way, so hours are a rough guide.");
  const metered = new Set(Object.values(LIMIT_SOURCES));
  const unread = new Set(all.filter(plan => !plan.windows.length && plan.activeHours).map(plan => plan.tool));
  for (const { row } of timed(calls, now - 14 * DAY, now, call => !metered.has(call.source))) unread.add(row.source);
  lines.push(`Based on ${plural(Math.round(sum(ranked, plan => plan.activeHours)), "active hour")} on plans with limit readings.`
    + (unread.size ? ` No limit reading: ${[...unread].map(tool => TOOL_NAMES[tool] ?? tool).join(", ")}.` : ""));
  return { id: "headroom", title: "Plan headroom", lines, tone: ranked.some(plan => plan.hours < 1) ? "amber" : "ok", pick: pick?.source ?? null };
}

// The Suggested strip. A default shown, never an action taken. Without a project it uses the one with the latest call.
function autoPick(opts) {
  const { calls, now = Date.now() } = opts;
  const project = opts.project ?? calls.reduce((last, call) => !last || call.at > last.at ? call : last, null)?.project ?? null;
  const card = planHeadroom({ ...opts, project });
  if (!card?.pick) return { id: "pick", title: "Suggested", lines: ["No pick yet.", card ? card.lines[0] : NEEDS], tone: "quiet" };
  const tool = LIMIT_SOURCES[card.pick];
  const topModel = (windowMs, sameProject) => {
    const spend = new Map();
    for (const { row } of timed(calls, now - windowMs, now, call => call.source === tool && call.model && (!sameProject || call.project === project))) {
      spend.set(row.model, (spend.get(row.model) ?? 0) + (row.cost ?? 0));
    }
    return [...spend].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  };
  const model = topModel(7 * DAY, true) ?? topModel(PLAN_DAYS * DAY, true) ?? topModel(PLAN_DAYS * DAY, false);
  const mix = project === null ? null : mixes({ ...opts, project }).find(found => found.tool === tool);
  return { id: "pick", title: "Suggested", lines: [
    `${TOOL_NAMES[tool]}${model ? ` with ${model}` : ""}${mix ? `, or ${mix.cheap} for subagents` : ""}.`, "Based on your last 14 days."], tone: "ok" };
}

// The hours of work a tool usually sees before a weekly window resets, and when that passes the hours left (outAt,
// or null). Null until 14 days and 7 working days of the last 4 weeks are known.
function weekly(calls, tool, window, now, timeZone) {
  const rows = timed(calls, now - 28 * DAY, now, call => call.source === tool);
  const quarters = new Set(rows.map(({ t }) => Math.floor(t / QUARTER)));
  const offset = zoneOffset(timeZone, now);
  const days = new Set([...quarters].map(quarter => Math.floor((quarter * QUARTER + offset) / DAY)));
  if (!rows.length || now - rows[0].t < 14 * DAY || days.size < 7) return null;
  // Each coming quarter hour counts by the share of the last 4 weeks the user worked in it.
  let demand = 0;
  let outAt = null;
  for (let quarter = Math.floor(now / QUARTER); quarter * QUARTER < Math.min(window.resets, now + 7 * DAY); quarter++) {
    for (let week = 1; week <= 4; week++) if (quarters.has(quarter - week * 672)) demand += 1 / 16;
    if (outAt === null && demand > window.hours) outAt = quarter * QUARTER;
  }
  return { demand, outAt };
}

// Card 2. Hours of work left per window across all projects, and for weekly windows whether that covers the hours
// the user usually works before the reset.
function runway(opts) {
  const { calls, now = Date.now(), timeZone } = opts;
  const lines = [];
  let tone = "ok";
  for (const plan of plans({ ...opts, project: null })) {
    if (plan.stale) continue;
    for (const window of plan.windows) {
      if (window.hours === null) continue;
      const head = `${plan.name} ${limitName(window.name)}: ${hrs(window.hours)} of work left.`;
      // A 5 hour window is too short for a rhythm.
      if (window.name !== "weekly" || window.resets === null) { lines.push(head); continue; }
      const week = weekly(calls, plan.tool, window, now, timeZone);
      if (!week) { lines.push(`${head} Still learning your week.`); continue; }
      const { demand, outAt } = week;
      const usual = `You usually work ${hrs(demand)} before`;
      if (window.hours >= demand * 0.8) {
        lines.push(`${head} ${usual} it resets on ${clock(window.resets, opts, { weekday: "long" })}. ${window.hours >= demand * 1.25 ? "Room to spare." : "Tight."}`);
      } else {
        tone = "amber";
        lines.push(`${head} ${usual} ${dayHour(window.resets, opts)}. At that pace it runs out around ${dayHour(outAt, opts)}.`);
      }
    }
  }
  if (!lines.length) return null;
  lines.push("This counts hours of work, from your own last 4 weeks. The run-out time on the limit bar counts idle time too.",
    "Based on 14 days of limit readings across all projects. It is your past rhythm, not a promise.");
  return { id: "runway", title: "Runway", lines, tone };
}

// What a call's tokens cost on a price entry, in USD, at the long prompt price once a prompt passes the entry's tier,
// as Haiku 5.5's does over 100K tokens. The rows carry no speed or region, so no fast or US multiplier applies.
const tokenCost = (price, call) => costOf(price, { ...call, input: call.input ?? 0 }).cost;

// Per tool where card 3 fires: the priciest model this project ran (top), its share of spend, and the same tokens
// repriced on the cheapest model of that tool the user has real experience with (cheap).
function mixes({ calls, project, prices = {}, now = Date.now() }) {
  const low = new Date(now - PLAN_DAYS * DAY).toISOString();
  const used = new Map();
  const mine = new Map();
  const rowsOf = (map, call) => {
    const models = map.get(call.source) ?? map.set(call.source, new Map()).get(call.source);
    return models.get(call.model) ?? models.set(call.model, []).get(call.model);
  };
  for (const call of calls) {
    if (!(call.at >= low) || !call.model) continue;
    rowsOf(used, call).push(call);
    if (call.project === project) rowsOf(mine, call).push(call);
  }
  const output = model => lookup(prices, model)?.output;
  const found = [];
  for (const [tool, models] of mine) {
    const cost = rows => sum(rows, call => call.cost ?? 0);
    const total = sum([...models.values()], cost);
    const priced = [...models.keys()].filter(model => Number.isFinite(output(model))).sort((a, b) => output(b) - output(a));
    const top = priced[0];
    if (models.size < 2 || total < 5 || !top || cost(models.get(top)) < total * 0.6) continue;
    const cheap = [...used.get(tool)].filter(([model, rows]) => rows.length >= 50 && output(model) < output(top))
      .sort((a, b) => output(a[0]) - output(b[0]))[0]?.[0];
    if (!cheap) continue;
    const rows = models.get(top);
    const from = lookup(prices, top);
    const to = lookup(prices, cheap);
    const all = [...models.values()].flat();
    found.push({ tool, top, cheap, share: cost(rows) / total, spent: cost(rows),
      repriced: sum(rows, call => (call.cost ?? 0) * (tokenCost(from, call) > 0 ? tokenCost(to, call) / tokenCost(from, call) : 1)),
      subagents: cost(rows.filter(call => call.agent === "subagent")), calls: all.length,
      sessions: new Set(all.map(call => call.session)).size });
  }
  return found;
}

// Card 3. What share of a tool's spend here sits on its priciest model, and what the same tokens cost on a cheaper one.
function modelMix(opts) {
  if (opts.project == null) return null;
  const found = mixes(opts);
  if (!found.length) return null;
  const lines = [];
  for (const mix of found) {
    lines.push(`${TOOL_NAMES[mix.tool] ?? mix.tool} here: ${percent(mix.share)} of spend on ${mix.top}. The same tokens on ${mix.cheap} would cost about ${usd(mix.repriced)} instead of ${usd(mix.spent)} at API prices.`);
    if (mix.subagents >= 2) lines.push(`Subagents ran on ${mix.top} for ${usd(mix.subagents)}. You already use ${mix.cheap}.`);
  }
  lines.push("Same tokens, different price. A cheaper model may need more tokens. Logs cannot show whether the cheaper model would have done the work as well.",
    `Based on ${plural(sum(found, mix => mix.calls), "call")} in ${plural(sum(found, mix => mix.sessions), "session")} over the last ${PLAN_DAYS} days.`);
  return { id: "model-mix", title: "Model mix", lines, tone: "ok" };
}

// The numbers behind card 4 in one project: the call where long sessions pass 100k tokens (n), the median main call
// after it (main), the median subagent call (subagent, null without one), and how many sessions back them. Null when
// too few sessions are long. Only tools that mark main and subagent calls count.
function handoffData({ calls, project, now = Date.now() }) {
  const sessions = new Map();
  const subagent = [];
  for (const { row } of timed(calls, now - PLAN_DAYS * DAY, now, call => call.project === project && call.agent != null)) {
    if (row.agent === "subagent") { if (row.cost != null) subagent.push(row.cost); } else if (row.session != null) {
      (sessions.get(row.session) ?? sessions.set(row.session, []).get(row.session)).push(row);
    }
  }
  const long = [...sessions.values()].filter(session => session.length >= 30);
  if (long.length < 5) return null;
  const turns = [];
  const after = [];
  for (const session of long) {
    const index = session.findIndex(call => call.input > 100000);
    if (index < 0) continue;
    turns.push(index + 1);
    for (const call of session.slice(index + 1)) if (call.cost != null) after.push(call.cost);
  }
  if (!after.length) return null;
  return { n: median(turns), main: median(after), subagent: subagent.length ? median(subagent) : null, long: long.length, turns: turns.length };
}
// Subagents pay off once a main call costs twice a subagent call.
const handsOff = found => found.subagent !== null && found.main >= 2 * found.subagent;

// Card 4. Where long sessions here pass 100k tokens of context, and what main calls cost after that next to subagent
// calls.
function handoff(opts) {
  const { calls, readings, project, now = Date.now() } = opts;
  if (project == null) return null;
  const found = handoffData(opts);
  if (!found) return null;
  const { n, main, subagent } = found;
  const lines = [`Long sessions here pass 100k tokens of context around call ${n}. After that each main call costs about ${usd(main)}.`
    + (subagent !== null ? ` Subagent calls here cost about ${usd(subagent)}.` : "")];
  if (handsOff(found)) lines.push(`Consider handing searches to subagents after about ${n} calls.`);
  let tone = "ok";
  for (const plan of readings ? plans(opts) : []) {
    if (plan.stale || !plan.binding || plan.hours >= 2) continue;
    // The window began no later than its first reading with this reset time.
    const first = timed(readings, 0, now, reading => reading.source === plan.source && reading.name === plan.binding.name && reading.resetsAt
      && Math.abs(Date.parse(reading.resetsAt) - plan.binding.resets) < SAME_WINDOW)[0];
    const inWindow = first ? timed(calls, first.t, now, call => call.source === plan.tool && call.agent != null) : [];
    const share = sum(inWindow, ({ row }) => row.agent === "subagent" ? row.cost ?? 0 : 0) / sum(inWindow, ({ row }) => row.cost ?? 0);
    if (share >= 0.5) {
      tone = "amber";
      lines.push(`Subagents used ${percent(share)} of this ${plan.name} window so far.`);
    }
  }
  lines.push("A subagent's result flows back into the main context, and subagents read files again. Logs show token counts, not whether the work got done faster.",
    `Based on ${plural(found.long, "session")} with 30 or more main calls in the last ${PLAN_DAYS} days, ${found.turns} of them past 100k tokens.`);
  return { id: "handoff", title: "Subagent handoff", lines, tone };
}

// How long OpenAI keeps a prompt cache, from https://developers.openai.com/api/docs/guides/prompt-caching (read
// 2026-12-02): at least 30 minutes on GPT-5.6 and later, about 30 on GPT-5.5, whose only retention is the extended one,
// and about 5 to 10 minutes in memory on earlier models, taken as 10.
function openaiCacheLife(model) {
  const match = /gpt-(\d+)(?:\.(\d+))?/i.exec(model ?? "");
  const [major, minor] = match ? [Number(match[1]), Number(match[2] ?? 0)] : [0, 0];
  return major > 5 || (major === 5 && minor >= 5) ? 30 * MINUTE : 10 * MINUTE;
}

// Cold restarts and unused one-hour writes in one span of a project's rows, oldest first.
function waste(rows, prices) {
  const sessions = new Map();
  const entries = new Map();
  const found = { spend: 0, breaks: 0, short: 0, extra: 0, sessions: 0, idle: 0, idleCost: 0 };
  for (const { t, row } of rows) {
    found.spend += row.cost ?? 0;
    if (row.session == null) continue;
    const session = sessions.get(row.session) ?? sessions.set(row.session, { last: t, hour: false, mid: false, unused: 0 }).get(row.session);
    const gap = t - session.last;
    session.last = t;
    if (gap > 5 * MINUTE && gap <= HOUR) session.mid = true;
    // lookup tries several spellings of a name, so each model is resolved once. These sums price no output, so a
    // price without an output rate still counts.
    if (!entries.has(row.model)) {
      const entry = lookup(prices, row.model);
      entries.set(row.model, entry && { ...entry, output: 0 });
    }
    const price = entries.get(row.model);
    // Anthropic keeps a cache 5 minutes, or an hour once the session writes with the 1 hour option. Models with no
    // price here are left out, since their misses cannot be priced.
    const life = price?.provider === "anthropic" ? (session.hour ? HOUR : 5 * MINUTE) : price?.provider === "openai" ? openaiCacheLife(row.model) : null;
    if (!life || !Number.isFinite(price.input)) continue;
    const cached = row.cached ?? 0;
    const write = row.cacheWrite ?? 0;
    const long = Math.min(row.cacheWrite1h ?? 0, write);
    if (gap > life && row.input >= 20000 && cached / row.input < 0.5) {
      found.breaks++;
      if (life === 5 * MINUTE && gap <= HOUR) found.short++;
      // costOf honors long-prompt tiers, fast mode and geo multipliers on both the actual call and a warm-cache equivalent.
      const actual = costOf(price, { ...row, output: 0 }).cost;
      const warm = costOf(price, { ...row, cached: row.input, cacheWrite: 0, cacheWrite1h: 0, output: 0 }).cost;
      found.extra += Math.max(0, actual - warm);
    }
    if (long > 0) {
      session.hour = true;
      session.unused += Math.max(0, costOf(price, { ...row, output: 0 }).cost - costOf(price, { ...row, cacheWrite1h: 0, output: 0 }).cost);
    }
  }
  for (const session of sessions.values()) {
    if (!session.hour || session.mid) continue;
    found.idle++;
    found.idleCost += session.unused;
  }
  found.sessions = sessions.size;
  return found;
}

// Card 5. What this project paid to resend context after the cache went cold, this week if that clears the bar, else
// over 30 days.
function cacheWaste({ calls, project, prices = {}, now = Date.now() }) {
  if (project == null) return null;
  const rows = timed(calls, now - PLAN_DAYS * DAY, now, call => call.project === project);
  for (const [span, days] of [["this week", 7], [`in the last ${PLAN_DAYS} days`, PLAN_DAYS]]) {
    const found = waste(rows.filter(({ t }) => t >= now - days * DAY), prices);
    if (found.breaks < 3 || found.extra < 1 || found.extra < found.spend * 0.05) continue;
    const lines = [`Coming back after breaks resent this project's context ${plural(found.breaks, "time")} ${span}. That cost about ${usd(found.extra)} more than a warm cache at API prices.`];
    if (found.short) lines.push(`Breaks under an hour made up ${found.short} of them. Finishing a step before a short break, or using the 1 hour cache, would keep it warm.`);
    if (found.idle) lines.push(`One-hour cache writes in ${plural(found.idle, "session")} were never needed. They added ${usd(found.idleCost)}.`);
    lines.push(`Based on ${plural(found.sessions, "session")} ${span}, at each provider's published cache prices.`);
    return { id: "cache-waste", title: "Cache waste", lines, tone: "ok" };
  }
  return null;
}

// The middle session by cost among a tool's sessions with 3 or more calls, or null under 3 such sessions.
function usualSession(rows) {
  const sessions = new Map();
  for (const item of rows) if (item.row.session != null) (sessions.get(item.row.session) ?? sessions.set(item.row.session, []).get(item.row.session)).push(item);
  const found = [...sessions.values()].filter(list => list.length >= 3).map(list => ({ list, cost: sum(list, ({ row }) => row.cost ?? 0) })).sort((a, b) => a.cost - b.cost);
  if (found.length < 3) return null;
  const middle = found[Math.floor((found.length - 1) / 2)].list;
  return { rows: middle.map(({ row }) => row), hours: activeHours(middle) };
}

// What the calls would cost with main calls on one price entry and subagent calls on another, scaled from what each
// call cost on its own model, as card 3 does. A call without a known price is priced on the new model alone.
function reprice(calls, prices, main, sub) {
  return sum(calls, call => {
    const to = call.agent === "subagent" ? sub : main;
    const from = lookup(prices, call.model);
    const base = Number.isFinite(from?.input) && Number.isFinite(from?.output) ? tokenCost(from, call) : 0;
    return base > 0 && call.cost != null ? call.cost * tokenCost(to, call) / base : tokenCost(to, call);
  });
}

// Banked resets from the Codex check: { count, credits: [{ type, expiresAt }] or null, observedAt }, or null.
function resetLines(found, checking, now, zone) {
  if (!found) return [checking ? "Banked resets show here after the next Codex check." : "Banked resets show here once the Codex check is on in Sources and settings."];
  if (!found.count) return ["No banked resets right now."];
  const credits = found.credits ?? [];
  const ends = credits.map(credit => Date.parse(credit.expiresAt)).filter(end => Number.isFinite(end) && end > now);
  const first = ends.length ? `The first expires on ${clock(Math.min(...ends), zone, { month: "long", day: "numeric" })}.`
    : credits.some(credit => credit.expiresAt === null) ? (found.count === 1 ? "It does not expire." : "They do not expire.") : "";
  return [`${plural(found.count, "banked reset")}. ${first}`.trim(),
    "Redeem one with /usage in the Codex CLI, or in the Codex app under Settings > Usage & billing, once a limit it covers has less than 80% left."];
}
const CLAUDE_RESETS = "Free resets, when offered, show in Settings > Usage on claude.ai and in the Claude desktop app. Usage Harbor cannot see them.";
// From GitHub's usage-based billing page for individuals, and the banner it describes for Business and Enterprise seats.
const COPILOT_RESETS = "Copilot's allowance comes back at the monthly reset. Before then, more room takes a plan upgrade or a budget for extra usage, which on Business and Enterprise seats you ask your admin for.";
// A list price per 1M tokens as people read it: cents under $1, whole dollars when the price is whole.
const rate = value => `$${value < 1 || !Number.isInteger(value) ? value.toFixed(2) : value}`;
const tokens = n => n >= 1e6 ? `${n / 1e6}M` : `${Math.round(n / 1000)}K`;

// The price list entry for one model id as two short lines, or null when the list has no price for it.
function priceText(entry) {
  if (!entry || entry.input == null || entry.output == null) return null;
  const tier = entry.tiers?.find(t => t.input != null && t.output != null);
  return { text: `${rate(entry.input)} in, ${rate(entry.output)} out per 1M tokens`,
    tier: tier ? `Prompts over ${tokens(tier.above)} tokens: ${rate(tier.input)} in, ${rate(tier.output)} out` : null };
}

// A prompt to paste before a task. It asks only for what an agent can do itself, which is to pick each subagent's model,
// and says where the limits stand, so the agent knows what the work has to last until. hold names the window to work
// without subagents until it resets. Past the first alert mark nothing makes the limits last, so the prompt says nothing
// of the kind.
function promptText(plan, rows, { hold, last, yes, now, zone }) {
  const limits = plan.windows.filter(window => !window.stale).map(window =>
    `My ${limitName(window.name)} limit is ${Math.round(window.usedPercent)}% used${window.resets ? ` and resets ${resetsExact(window.resets, now, zone)}` : ""}.`);
  const lines = [`Follow this model plan for the task below${last && limits.length ? `, so my ${plan.name} limits last until they reset` : ""}.`, ...limits];
  if (hold) lines.push(`Work without subagents until the ${limitName(hold)} limit resets.`);
  else {
    if (yes) lines.push("Hand searches and research to subagents.");
    lines.push(plan.tool === "codex" ? "When you spawn a subagent, ask for the model and reasoning effort for its kind of work:"
      : "When you start a subagent, set its model for its kind of work:", ...rows.map(row => `- ${WORK[row.work]}: ${spawnText(row)}`));
  }
  return [...lines, "", "Task:"].join("\n");
}

// The rows of one seat of a limit source. The default account's readings are the ones the ledger marks mine (a row
// without the mark counts when it names no seat) and its calls are the default folders'. Another seat has its own
// readings and the calls of the folder added for it, when one is.
function seatRows({ calls, readings }, source, tool, seat) {
  return {
    calls: calls.filter(call => {
      if (call.source !== tool) return false;
      if (seat.verified) return call.seat === seat.seat || (seat.isDefault && call.seat == null && call.account == null);
      return seat.isDefault ? call.account == null : seat.account != null && call.account === seat.account;
    }),
    readings: readings.filter(reading => reading.source === source && (seat.isDefault ? Boolean(reading.mine ?? !reading.seat) : reading.seat === seat.seat)),
  };
}
const DEFAULT_SEAT = { seat: null, isDefault: true, label: "default", dir: null, account: null };
const folderName = seat => seat.isDefault ? "the default folder" : seat.label ? `the ${seat.label} folder` : "another folder";
// The most used window, which the alert marks and the warning go by. A reading settles it, with no history.
const fullest = windows => windows.reduce((top, window) => !top || window.usedPercent > top.usedPercent ? window : top, null);

// Non-metered active tools in the last 14 days (e.g. Antigravity, Gemini CLI, OpenCode), summarized strictly from logged calls.
function otherToolsSummary(calls, prices, now) {
  const metered = new Set(Object.values(LIMIT_SOURCES));
  const groups = new Map();
  for (const { row } of timed(calls, now - 14 * DAY, now, call => !metered.has(call.source))) {
    const entry = groups.get(row.source) ?? groups.set(row.source, {
      source: row.source,
      name: TOOL_NAMES[row.source] ?? row.source,
      cost: 0,
      calls: 0,
      unpriced: 0,
      input: 0,
      cached: 0,
      sessions: new Set(),
      models: new Map(),
      rows: [],
    }).get(row.source);
    const cost = row.cost ?? 0;
    // Counted like the ledger does, so a missing price never reads as a free call.
    const unpriced = row.cost == null && row.input != null ? 1 : 0;
    entry.cost += cost;
    entry.unpriced += unpriced;
    if (row.granularity !== "session") entry.calls++;
    entry.input += row.input ?? 0;
    entry.cached += row.cached ?? 0;
    if (row.session) entry.sessions.add(row.session);
    entry.rows.push(row);
    const modelName = row.model || "Unknown";
    const mod = entry.models.get(modelName) ?? entry.models.set(modelName, {
      model: modelName, calls: 0, cost: 0, unpriced: 0, input: 0, cached: 0, rows: [],
    }).get(modelName);
    if (row.granularity !== "session") mod.calls++;
    mod.cost += cost;
    mod.unpriced += unpriced;
    mod.input += row.input ?? 0;
    mod.cached += row.cached ?? 0;
    mod.rows.push(row);
  }
  const list = [];
  for (const entry of groups.values()) {
    if (!entry.calls && !entry.cost) continue;
    const models = [...entry.models.values()].sort((a, b) => b.cost - a.cost || b.calls - a.calls);
    let note = null;
    const pricedModels = models.filter(m => Number.isFinite(lookup(prices, m.model)?.output));
    if (pricedModels.length >= 2 && entry.cost >= 1) {
      const sortedByRate = [...pricedModels].sort((a, b) => lookup(prices, b.model).output - lookup(prices, a.model).output);
      const top = sortedByRate[0];
      const cheap = [...sortedByRate].reverse().find(m => m.model !== top.model && m.calls >= 10
        && lookup(prices, m.model).output < lookup(prices, top.model).output);
      if (cheap && top.cost >= entry.cost * 0.6) {
        const from = lookup(prices, top.model);
        const to = lookup(prices, cheap.model);
        const repriced = sum(top.rows, c => (c.cost ?? 0) * (tokenCost(from, c) > 0 ? tokenCost(to, c) / tokenCost(from, c) : 1));
        note = `${percent(top.cost / entry.cost)} of spend went to ${top.model}. The same tokens on ${cheap.model} would cost about ${usd(repriced)} instead of ${usd(top.cost)} at API prices.`;
      }
    }
    list.push({
      source: entry.source,
      name: entry.name,
      cost: entry.cost,
      calls: entry.calls,
      unpriced: entry.unpriced,
      sessions: entry.sessions.size,
      cacheRate: entry.input > 0 ? entry.cached / entry.input : null,
      models: models.slice(0, 6).map(m => ({
        model: m.model,
        calls: m.calls,
        cost: m.cost,
        unpriced: m.unpriced,
        share: entry.cost > 0 ? m.cost / entry.cost : 0,
        cacheRate: m.input > 0 ? m.cached / m.input : null,
        price: priceText(lookup(prices, m.model)),
      })),
      note,
    });
  }
  return list.sort((a, b) => b.cost - a.cost || b.calls - a.calls);
}

// The Suggestions tab. For each tool with a role table and some use or a limit reading, a plan per seat: room left per
// window, a main model and a subagent verdict from the role table and card 4's numbers, what a usual session would cost
// on those models and use of each limit at the past pace, and the lines to copy. Each tool shows the plan of the seat
// with the most room and lists every seat's in plans. seats holds main's accounts per limit source, the default first:
// { seat, isDefault, label, dir, account }, where account is the label the folder's calls carry, if it is read. mark is
// the first alert mark. resets is { codex } from the Codex check and checking whether that check is on. until is when
// the plans next change with no new row.
function suggestions(opts) {
  const { calls, readings, prices = {}, now = Date.now(), resets = {}, checking = false, mark = 80, seats = {} } = opts;
  const at = ms => exactAt(ms, now, opts);
  const after = window => window.resets ? ` once it resets ${resetsExact(window.resets, now, opts)}` : " once it resets";
  const chosen = { calls: [], readings: [] };
  const tools = [];
  let until = Infinity;
  for (const [source, tool] of Object.entries(LIMIT_SOURCES)) {
    const main = role(tool, "implementation");
    const research = role(tool, "research");
    if (!main || !research) continue;
    const rows = ROLES.filter(row => row.tool === tool);
    const found = (seats[source] ?? [DEFAULT_SEAT]).map(seat => {
      const own = seatRows({ calls, readings }, source, tool, seat);
      const plan = plans({ ...own, project: null, now }).find(item => item.source === source);
      return { seat, own, plan, recent: timed(own.calls, now - 14 * DAY, now, () => true), top: fullest(plan.windows) };
    }).filter(item => item.plan.windows.length || item.recent.length);
    if (!found.length) continue;
    // The most room: under the first alert mark and least used, then a seat with no reading yet, then the least used.
    // A tie keeps main's order, which puts the default account first.
    const tier = item => item.top === null ? 1 : item.top.usedPercent < mark ? 2 : 0;
    const best = found.reduce((a, b) => tier(b) > tier(a) || (tier(b) === tier(a) && b.top !== null && b.top.usedPercent < a.top.usedPercent) ? b : a);
    // One at a time, as a spread of a large ledger's calls overflows the stack.
    for (const row of best.own.calls) chosen.calls.push(row);
    for (const row of best.own.readings) chosen.readings.push(row);
    const planned = found.map(item => {
      const { seat, own, plan, recent, top } = item;
      until = Math.min(until, ...plan.windows.map(window => window.changes));
      // In this seat's folder: a slash command or config line in the default one, a command that starts the tool in
      // any other, with the tool's own folder variable.
      const line = row => seat.isDefault || !seat.dir ? { line: sessionLine(row) } : { start: startLine(row, seat.dir) };
      const usual = usualSession(recent);
      // At or past the first alert mark: another seat of this tool under it, else the cheapest model while there is
      // room, else the reset.
      const warn = top !== null && top.usedPercent >= mark ? top : null;
      // The usual model is back only once every window at or past the mark has reset, so the last of those resets is named.
      const back = warn && plan.windows.filter(window => window.usedPercent >= mark)
        .reduce((last, window) => (window.resets ?? Infinity) > (last.resets ?? Infinity) ? window : last, warn);
      const roomy = warn && found.filter(other => other !== item && other.top !== null && other.top.usedPercent < mark)
        .reduce((a, b) => !a || b.top.usedPercent < a.top.usedPercent ? b : a, null);
      // Rounded as the bar beside it is, so a bar reading 100% used never sits beside a model to switch to.
      const wait = Boolean(warn && !roomy && Math.round(warn.usedPercent) >= 100);
      // The room left will not carry a usual session, so the whole session moves to the cheaper model until the reset.
      const tight = !warn && usual !== null && !plan.stale && plan.hours !== null && plan.hours < usual.hours;
      const cheap = tight || Boolean(warn && !roomy && !wait);
      const project = recent.at(-1)?.row.project ?? null;
      const handed = project === null ? null : handoffData({ calls: own.calls, project, now });
      const yes = !warn && !tight && handed !== null && handsOff(handed);
      let subagents;
      if (cheap) subagents = { head: "No.", text: `The whole session already runs on ${research.name}, so a subagent would save nothing.` };
      else if (warn) subagents = { head: "No.", text: "Subagents draw on the same limit, so they would not make it last." };
      else if (!handed) subagents = { head: null, text: project === null ? "No sessions to judge yet." : `Not enough long sessions in ${project} to judge yet.` };
      else if (handed.subagent === null) subagents = { head: null, text: `No subagent calls in ${project} yet to compare with.` };
      else {
        const costs = `a main call costs about ${usd(handed.main)} and a subagent call about ${usd(handed.subagent)}`;
        subagents = yes ? { head: "Yes, for searches.", text: `Long sessions in ${project} pass 100k tokens of context around call ${handed.n}. After that ${costs}.`, line: defaultsLine(research) }
          : { head: "No.", text: `After call ${handed.n} in ${project}, ${costs}, so handing work off would save little.` };
      }
      const pick = cheap ? research : main;
      const binding = plan.binding;
      const lead = warn && `The ${limitName(warn.name)} limit is ${Math.round(warn.usedPercent)}% used${warn.resets ? ` and resets ${resetsExact(warn.resets, now, opts)}` : ""}.`;
      const answer = roomy ? `${lead} Switch to ${folderName(roomy.seat)}, which has used ${Math.round(roomy.top.usedPercent)}% of its ${limitName(roomy.top.name)} limit.`
        : wait ? `${lead} Wait for the reset.`
        : warn ? `${lead} Use ${research.name} ${warn.resets ? "until it resets" : "for now"}.`
        : tight ? `${research.name} ${binding.resets ? `until ${at(binding.resets)}` : "for now"}, then ${main.name}`
        : yes ? `${main.name}, with ${research.name} subagents for searches` : main.name;
      // Another folder runs on its own account, so the line starts the tool there.
      const there = roomy && (roomy.seat.isDefault ? startLine(main) : roomy.seat.dir ? startLine(main, roomy.seat.dir) : null);
      const model = roomy ? { head: `${main.name}, in ${folderName(roomy.seat)}.`, text: there ? `The line below starts ${plan.name} there.` : `Start ${plan.name} there.`, start: there }
        : wait ? { head: "Wait for the reset.", text: `${main.name} again${after(back)}.` }
        : warn ? { head: `${research.name}.`, text: `It has the lowest price per token of the models below. ${main.name} again${after(back)}.`, ...line(research) }
        : tight ? { head: `${research.name}.`, text: `Your usual session runs ${hrs(usual.hours)}, and the ${limitName(binding.name)} limit has ${hrs(plan.hours)} of work left. ${main.name} again${after(binding)}.`, ...line(research) }
        : { head: `${main.name}.`, text: `${main.note}.${usual && plan.hours !== null && !plan.stale ? " Your usual session fits in the room left." : ""}`, ...line(main) };
      // What a usual session would cost here. Not shown when the work moves to another folder or waits for the reset.
      let estimate = null;
      const mainPrice = lookup(prices, pick.id);
      const subPrice = lookup(prices, yes ? research.id : pick.id);
      if (usual && mainPrice && subPrice && !roomy && !wait) {
        const cost = reprice(usual.rows, prices, mainPrice, subPrice);
        // Shares pace by cost where limit use tracks it, else by the hours the session runs.
        const shares = plan.windows.map(window => {
          const pace = plan.pace[window.name];
          if (!pace || pace.hours < 4 || pace.rise < 10) return null;
          const share = pace.tracks ? cost * pace.k : usual.hours * pace.perHour;
          return `${share < 1 ? "under 1%" : `about ${Math.round(share)}%`} of the ${limitName(window.name)} limit`;
        }).filter(Boolean);
        estimate = `A session like your usual one runs ${hrs(usual.hours)}. On ${yes ? "these models" : "this model"} it would cost about ${usd(cost)} at API prices`
          + (shares.length ? ` and use ${shares.join(" and ")}.` : ".");
      }
      // Hours left per window. The bar beside it says when it resets, from the reading it draws.
      const room = plan.windows.map(window => {
        const parts = [];
        if (window.stale) parts.push("The reading is over 30 minutes old, so no hours are worked out.");
        else if (window.hours !== null) {
          parts.push(window.lasts ? "It lasts until then at your usual pace." : `${capital(hrs(window.hours))} of work left at your usual pace.`);
          const week = window.name === "weekly" && window.resets !== null ? weekly(own.calls, tool, window, now, opts.timeZone) : null;
          if (week) parts.push(`You usually work ${hrs(week.demand)} before then.`);
        }
        return { name: window.name, text: parts.join(" ") };
      });
      return { seat: seat.seat, answer, estimate, room, main: model, subagents,
        prompt: promptText(plan, rows, { hold: tight ? binding.name : warn ? warn.name : null, last: !warn, yes, now, zone: opts }) };
    });
    tools.push({ source, tool, name: TOOL_NAMES[tool], ...planned[found.indexOf(best)], plans: planned,
      roles: rows.map(row => ({ work: WORK[row.work], name: row.name, effort: row.effort ?? null, line: agentLine(row),
        price: priceText(lookup(prices, row.id)), title: row.title, source: row.source, checked: row.checked, own: row.own, note: row.note })),
      notes: NOTES[tool] ?? [], pins: pinsLine(tool),
      resets: tool === "codex" ? resetLines(resets.codex, checking, now, opts) : [tool === "copilot" ? COPILOT_RESETS : CLAUDE_RESETS] });
  }
  // The summary ranks the seat each tool shows.
  const headroom = planHeadroom({ ...opts, ...chosen, project: null });
  for (const item of tools) item.pick = headroom?.pick === item.source;
  const otherTools = otherToolsSummary(calls, prices, now);
  return { summary: headroom ? headroom.lines[0] : NEEDS, tools, ...(otherTools.length ? { otherTools } : {}), until };
}

module.exports = { PLAN_DAYS, costLink, planHeadroom, autoPick, runway, modelMix, handoff, cacheWaste, usualSession, suggestions };
