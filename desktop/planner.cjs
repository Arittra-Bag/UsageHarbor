"use strict";

// The project planner's cards as pure functions over plain rows. Call rows are what the ledger stores (source, model,
// project, session, agent, input, cached, cacheWrite, cacheWrite1h, output, cost, at). Limit readings are limit_history
// rows (source, name, usedPercent, resetsAt, at). Pass default account rows only, because limits describe that account.
// prices is the catalog's models map in USD per 1M tokens. Money is at API prices. Nothing here judges the work itself.
// Each card is { id, title, lines, tone } with tone ok, amber or quiet, or null when the data is too thin to say anything.
const { lookup } = require("./pricing.cjs");

const MINUTE = 60000;
const QUARTER = 15 * MINUTE;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// Limit source to the call source it meters, and display names, as in ledger.cjs and app.js.
const LIMIT_SOURCES = { claude: "claude-code", codex: "codex", copilot: "copilot" };
const TOOL_NAMES = { "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", gemini: "Gemini CLI", copilot: "Copilot CLI",
  cline: "Cline, Roo Code, Kilo Code", qwen: "Qwen Code", relay: "API via relay" };
// A reset time drifts by seconds between readings, so reset times within an hour are one window, as in alerts.cjs.
const SAME_WINDOW = HOUR;
// Limit use tracks cost when a single points per dollar figure explains each day's rise to within this share.
const MAX_SPREAD = 0.35;
const NEEDS = "Usage Harbor needs a few hours of use with limit readings to compare plans. Claude limits need the statusline bridge.";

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

function clock(ms, timeZone, options) {
  return new Intl.DateTimeFormat("en-US", { timeZone, ...options }).format(ms).replace(/\s([AP]M)$/, (all, half) => ` ${half.toLowerCase()}`);
}
const dayHour = (ms, timeZone) => clock(ms, timeZone, { weekday: "long", hour: "numeric" });
const resetsText = (ms, now, timeZone) => ms - now < DAY ? `at ${clock(ms, timeZone, { hour: "numeric", minute: "2-digit" })}` : dayHour(ms, timeZone);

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
        return { name: row.name, usedPercent: row.usedPercent, resets, hours, byCost,
          stale: now - t > 30 * MINUTE && lastCall > t, lasts: hours !== null && resets !== null && (resets - now) / HOUR < hours };
      });
    // The window that fills first binds. One that outlasts its own reset cannot stop the work.
    const withPace = windows.filter(window => window.hours !== null);
    const open = withPace.filter(window => !window.lasts);
    const binding = (open.length ? open : withPace).reduce((best, window) => !best || window.hours < best.hours ? window : best, null);
    return { source, tool, name: TOOL_NAMES[tool], windows, binding, hours: binding ? (binding.lasts ? Infinity : binding.hours) : null,
      stale: windows.some(window => window.stale), full: windows.some(window => window.usedPercent >= 95),
      own: Boolean(binding?.byCost) && paced === mine && project !== null, used: project === null || mine.length > 0,
      activeHours: activeHours(rows) };
  });
}

// Card 1. Which plan has the most room for the next long task. pick is the limit source, or null when none qualifies.
function planHeadroom(opts) {
  const { calls, project = null, now = Date.now(), timeZone } = opts;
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
    const room = pick.binding.lasts ? `Its ${pick.binding.name} limit lasts until it resets.`
      : `${capital(hrs(pick.hours))} of work ${pace(pick)} before its ${pick.binding.name} limit.`;
    // Within 20 percent of each other is a tie.
    lines.push(next && next.hours >= pick.hours * 0.8 ? `For ${where}, ${pick.name} and ${next.name} both have room. ${pick.name}: ${room}`
      : `For ${where}, ${pick.name} has the most room. ${room}`);
  }
  for (const plan of ranked) {
    if (plan === pick) continue;
    const { binding } = plan;
    const resets = binding.resets === null ? "" : ` Resets ${resetsText(binding.resets, now, timeZone)}.`;
    lines.push(binding.lasts ? `${plan.name}: its ${binding.name} window lasts until it resets.${resets}`
      : `${plan.name}: ${hrs(plan.hours)} ${pace(plan)} before its ${binding.name} window fills.${resets}`);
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
  const spend = new Map();
  for (const { row } of timed(calls, now - 7 * DAY, now, call => call.source === tool && call.project === project && call.model)) {
    spend.set(row.model, (spend.get(row.model) ?? 0) + (row.cost ?? 0));
  }
  const model = [...spend].sort((a, b) => b[1] - a[1])[0]?.[0];
  const mix = project === null ? null : mixes({ ...opts, project }).find(found => found.tool === tool);
  return { id: "pick", title: "Suggested", lines: [
    `${TOOL_NAMES[tool]}${model ? ` with ${model}` : ""}${mix ? `, or ${mix.cheap} for subagents` : ""}.`, "Based on your last 14 days."], tone: "ok" };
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
      const head = `${plan.name} ${window.name}: ${hrs(window.hours)} of work left.`;
      // A 5 hour window is too short for a rhythm.
      if (window.name !== "weekly" || window.resets === null) { lines.push(head); continue; }
      const rows = timed(calls, now - 28 * DAY, now, call => call.source === plan.tool);
      const quarters = new Set(rows.map(({ t }) => Math.floor(t / QUARTER)));
      const offset = zoneOffset(timeZone, now);
      const days = new Set([...quarters].map(quarter => Math.floor((quarter * QUARTER + offset) / DAY)));
      if (!rows.length || now - rows[0].t < 14 * DAY || days.size < 7) { lines.push(`${head} Still learning your week.`); continue; }
      // Each coming quarter hour counts by the share of the last 4 weeks the user worked in it.
      let demand = 0;
      let outAt = null;
      for (let quarter = Math.floor(now / QUARTER); quarter * QUARTER < Math.min(window.resets, now + 7 * DAY); quarter++) {
        for (let week = 1; week <= 4; week++) if (quarters.has(quarter - week * 672)) demand += 1 / 16;
        if (outAt === null && demand > window.hours) outAt = quarter * QUARTER;
      }
      const usual = `You usually work ${hrs(demand)} before`;
      if (window.hours >= demand * 0.8) {
        lines.push(`${head} ${usual} it resets on ${clock(window.resets, timeZone, { weekday: "long" })}. ${window.hours >= demand * 1.25 ? "Room to spare." : "Tight."}`);
      } else {
        tone = "amber";
        lines.push(`${head} ${usual} ${dayHour(window.resets, timeZone)}. At that pace it runs out around ${dayHour(outAt, timeZone)}.`);
      }
    }
  }
  if (!lines.length) return null;
  lines.push("This counts hours of work, from your own last 4 weeks. The run-out time on the limit bar counts idle time too.",
    "Based on 14 days of limit readings across all projects. It is your past rhythm, not a promise.");
  return { id: "runway", title: "Runway", lines, tone };
}

// What a call's tokens cost on a price entry, in USD.
// shortcut: no long context tiers or fast and geo multipliers, fine for a ratio between two models. Use costOf from
// pricing.cjs if it is ever exported.
function tokenCost(price, call) {
  const cached = call.cached ?? 0;
  const write = call.cacheWrite ?? 0;
  const long = Math.min(call.cacheWrite1h ?? 0, write);
  const write5m = price.cacheWrite ?? price.input;
  return (Math.max(0, (call.input ?? 0) - cached - write) * price.input + cached * (price.cacheRead ?? price.input)
    + (write - long) * write5m + long * (price.cacheWrite1h ?? write5m) + (call.output ?? 0) * price.output) / 1e6;
}

// Per tool where card 3 fires: the priciest model this project ran (top), its share of spend, and the same tokens
// repriced on the cheapest model of that tool the user has real experience with (cheap).
function mixes({ calls, project, prices = {}, now = Date.now() }) {
  const low = new Date(now - 30 * DAY).toISOString();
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
    `Based on ${plural(sum(found, mix => mix.calls), "call")} in ${plural(sum(found, mix => mix.sessions), "session")} over the last 30 days.`);
  return { id: "model-mix", title: "Model mix", lines, tone: "ok" };
}

// Card 4. Where long sessions here pass 100k tokens of context, and what main calls cost after that next to subagent
// calls. Only tools that mark main and subagent calls count.
function handoff(opts) {
  const { calls, readings, project, now = Date.now() } = opts;
  if (project == null) return null;
  const sessions = new Map();
  const subagent = [];
  for (const { row } of timed(calls, now - 30 * DAY, now, call => call.project === project && call.agent != null)) {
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
  const n = median(turns);
  const main = median(after);
  const lines = [`Long sessions here pass 100k tokens of context around call ${n}. After that each main call costs about ${usd(main)}.`
    + (subagent.length ? ` Subagent calls here cost about ${usd(median(subagent))}.` : "")];
  if (subagent.length && main >= 2 * median(subagent)) lines.push(`Consider handing searches to subagents after about ${n} calls.`);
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
    `Based on ${plural(long.length, "session")} with 30 or more main calls in the last 30 days, ${turns.length} of them past 100k tokens.`);
  return { id: "handoff", title: "Subagent handoff", lines, tone };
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
    // lookup tries several spellings of a name, so each model is resolved once.
    if (!entries.has(row.model)) entries.set(row.model, lookup(prices, row.model));
    const price = entries.get(row.model);
    // Anthropic keeps a cache 5 minutes, or an hour once the session writes with the 1 hour option. OpenAI is taken
    // as 10 minutes. Models with no price here are left out, since their misses cannot be priced.
    const life = price?.provider === "anthropic" ? (session.hour ? HOUR : 5 * MINUTE) : price?.provider === "openai" ? 10 * MINUTE : null;
    if (!life || !Number.isFinite(price.input)) continue;
    const cached = row.cached ?? 0;
    const write = row.cacheWrite ?? 0;
    const long = Math.min(row.cacheWrite1h ?? 0, write);
    const write5m = price.cacheWrite ?? price.input;
    const premium = (price.cacheWrite1h ?? write5m) - write5m;
    if (gap > life && row.input >= 20000 && cached / row.input < 0.5) {
      found.breaks++;
      if (life === 5 * MINUTE && gap <= HOUR) found.short++;
      found.extra += ((row.input - cached) * (price.input - (price.cacheRead ?? price.input)) + write * (write5m - price.input) + long * premium) / 1e6;
    }
    if (long > 0) {
      session.hour = true;
      session.unused += long * premium / 1e6;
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
  const rows = timed(calls, now - 30 * DAY, now, call => call.project === project);
  for (const [span, days] of [["this week", 7], ["in the last 30 days", 30]]) {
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

module.exports = { costLink, planHeadroom, autoPick, runway, modelMix, handoff, cacheWaste };
