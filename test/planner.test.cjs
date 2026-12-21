"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { costLink, planHeadroom, autoPick, runway, modelMix, handoff, cacheWaste, suggestions } = require("../desktop/planner.cjs");

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// A Wednesday at noon UTC.
const NOW = Date.parse("2026-12-02T12:00:00.000Z");
const at = ms => new Date(ms).toISOString();
const call = over => ({ source: "codex", model: "gpt-5", project: "harbor-app", session: "s1", agent: null, input: 1000, cached: 0,
  cacheWrite: 0, cacheWrite1h: 0, output: 100, cost: 1, ...over, at: at(over.at) });
const reading = (source, name, ms, usedPercent, resetsAt) => ({ source, name, usedPercent, resetsAt: at(resetsAt), at: at(ms) });
const PRICES = {
  "claude-opus": { provider: "anthropic", input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75, cacheWrite1h: 30 },
  "claude-sonnet": { provider: "anthropic", input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 },
};

// Two hours of work from noon on each given day, one call per quarter hour, with a limit reading before and after.
// rise is the percent each day adds, a number or one per day.
function work(tool, source, name, days, { cost, rise, project = "harbor-app", agent = null, model = "gpt-5", readingsFor = days }) {
  const calls = [];
  const readings = [];
  days.forEach((ago, index) => {
    const start = NOW - ago * DAY;
    for (let i = 0; i < 8; i++) calls.push(call({ source: tool, project, agent, model, cost, session: `${tool}-${ago}`, at: start + 5 * MINUTE + i * 15 * MINUTE }));
    if (!readingsFor.includes(ago)) return;
    const reset = start + 10 * DAY;
    readings.push(reading(source, name, start, 10, reset), reading(source, name, start + 2 * HOUR, 10 + (rise[index] ?? rise), reset));
  });
  return { calls, readings };
}

const WEEK = [1, 2, 3, 4, 5, 6];
// Codex burns 2 points per active hour and Claude Code 20, both in step with cost.
function both({ codex = {}, claude = {}, codexNow = [40, NOW + 3 * DAY], claudeNow = [70, NOW + 2 * HOUR] } = {}) {
  const a = work("codex", "codex", "weekly", WEEK, { cost: 1, rise: 4, ...codex });
  const b = work("claude-code", "claude", "5 hour", WEEK, { cost: 2, rise: 40, ...claude });
  return { calls: [...a.calls, ...b.calls], now: NOW, timeZone: "UTC", locale: "en-US", project: "harbor-app", readings: [...a.readings, ...b.readings,
    reading("codex", "weekly", NOW - 5 * MINUTE, ...codexNow), reading("claude", "5 hour", NOW - 5 * MINUTE, ...claudeNow)] };
}

test("costLink says whether limit use tracks cost", () => {
  const steady = both();
  const link = costLink(steady.calls, steady.readings, { now: NOW });
  assert.deepEqual({ ...link.codex.weekly }, { rise: 24, cost: 48, hours: 12, k: 0.5, perHour: 2, spread: 0, tracks: true });
  assert.equal(link.claude["5 hour"].k, 2.5);
  assert.deepEqual(link.copilot, {});
  // The same cost every day but a rise that swings: one points per dollar figure explains little of it.
  const swinging = both({ codex: { rise: [1, 12, 1, 12, 1, 12] } });
  const weak = costLink(swinging.calls, swinging.readings, { now: NOW }).codex.weekly;
  assert.equal(weak.tracks, false);
  assert.ok(weak.spread > 0.8);
  assert.equal(weak.perHour, 3.25);
});

test("plan headroom picks the plan with the most room at this project's pace", () => {
  const card = planHeadroom(both());
  assert.equal(card.id, "headroom");
  assert.equal(card.pick, "codex");
  assert.equal(card.tone, "ok");
  assert.deepEqual(card.lines, [
    "For a long task in harbor-app, Codex has the most room. About 30 hours of work at this project's pace before its weekly limit.",
    "Claude Code: about 1.5 hours at this project's pace before its 5 hour window fills. Resets at 2:00 PM.",
    "Pace from the last 14 days. Each provider counts its limit in its own way, so hours are a rough guide.",
    "Based on 24 active hours on plans with limit readings.",
  ]);
});

test("plan headroom falls back to limit percent per hour when the cost link is weak", () => {
  const card = planHeadroom(both({ codex: { rise: [1, 12, 1, 12, 1, 12] } }));
  assert.equal(card.lines[0], "For a long task in harbor-app, Codex has the most room. About 18 hours of work at your usual pace before its weekly limit.");
  assert.ok(card.lines.includes("Limit use did not follow cost closely, so pace here is limit percent per active hour."));
});

test("plan headroom never picks an unused, stale or nearly full plan while another has room", () => {
  // Codex was never used in this project, so it keeps the usual pace label and is not the pick.
  const unused = planHeadroom(both({ codex: { project: "other" } }));
  assert.equal(unused.pick, "claude");
  assert.match(unused.lines[1], /^Codex: about 30 hours at your usual pace before its weekly window fills\. Resets Saturday 12 PM\.$/);
  // With Claude Code under an hour from full, the unused plan is the pick after all, and the card turns amber.
  const forced = planHeadroom(both({ codex: { project: "other" }, claudeNow: [90, NOW + 2 * HOUR] }));
  assert.equal(forced.pick, "codex");
  assert.equal(forced.tone, "amber");
  assert.match(forced.lines[1], /^Claude Code: under 1 hour /);

  assert.equal(planHeadroom(both({ codexNow: [96, NOW + 3 * DAY] })).pick, "claude");

  const stale = both();
  stale.readings = stale.readings.map(r => r.source === "codex" && r.at === at(NOW - 5 * MINUTE) ? { ...r, at: at(NOW - 2 * HOUR) } : r);
  stale.calls.push(call({ at: NOW - HOUR }));
  const card = planHeadroom(stale);
  assert.equal(card.pick, "claude");
  assert.ok(card.lines.includes("Codex: its limit reading is over 30 minutes old, so it is not ranked."));
});

test("plan headroom calls plans within 20 percent a tie, names tools with no reading and stays silent without a pace", () => {
  const tie = both({ claude: { rise: 2 }, claudeNow: [70, NOW + 3 * DAY] });
  tie.calls.push(call({ source: "gemini", at: NOW - DAY }));
  const card = planHeadroom(tie);
  assert.match(card.lines[0], /^For a long task in harbor-app, (Codex and Claude Code|Claude Code and Codex) both have room\./);
  assert.equal(card.lines.at(-1), "Based on 24 active hours on plans with limit readings. No limit reading: Gemini CLI.");

  // A window that resets before the hours could fit is no limit at all.
  assert.match(planHeadroom(both({ claudeNow: [70, NOW + HOUR] })).lines[0], /Claude Code has the most room\. Its 5 hour limit lasts until it resets\./);

  const thin = both();
  assert.equal(planHeadroom({ ...thin, readings: [] }), null);
  // One short day is under 4 active hours and under 10 points of rise.
  const short = work("codex", "codex", "weekly", [1], { cost: 1, rise: 4 });
  assert.equal(planHeadroom({ ...thin, calls: short.calls, readings: [...short.readings, reading("codex", "weekly", NOW - 5 * MINUTE, 40, NOW + 3 * DAY)] }), null);
});

test("a reading without a reset time stops counting once its window has passed", () => {
  const codex = work("codex", "codex", "weekly", WEEK, { cost: 1, rise: 4 });
  const claude = work("claude-code", "claude", "5 hour", [3, 4, 5, 6], { cost: 2, rise: 40 });
  const data = ago => ({ calls: [...codex.calls, ...claude.calls], now: NOW, timeZone: "UTC", locale: "en-US", project: "harbor-app", readings: [...codex.readings,
    ...claude.readings, reading("codex", "weekly", NOW - 5 * MINUTE, 40, NOW + 3 * DAY), { ...reading("claude", "5 hour", NOW - ago, 95, 0), resetsAt: null }] });
  // Monday's 95% five hour reading is over by Wednesday.
  const card = planHeadroom(data(2 * DAY));
  assert.equal(card.pick, "codex");
  assert.ok(!card.lines.some(line => line.startsWith("Claude Code")));
  // Inside its window it still counts.
  assert.ok(planHeadroom(data(4 * HOUR)).lines.some(line => line.startsWith("Claude Code: under 1 hour")));
});

test("auto-pick names the tool and its top model here, and never guesses", () => {
  const data = both();
  // No project given: the one with the latest call is used.
  assert.deepEqual(autoPick({ ...data, project: undefined }).lines, ["Codex with gpt-5.", "Based on your last 14 days."]);
  const none = autoPick({ ...data, readings: [] });
  assert.equal(none.lines[0], "No pick yet.");
  assert.match(none.lines[1], /needs a few hours of use with limit readings/);
});

test("runway compares hours left with the hours usually worked before a weekly reset", () => {
  const month = Array.from({ length: 28 }, (_, i) => i + 1);
  const data = (used, days = month) => {
    const { calls, readings } = work("codex", "codex", "weekly", days, { cost: 1, rise: 4, readingsFor: days.filter(ago => ago < 14) });
    return { calls, now: NOW, timeZone: "UTC", locale: "en-US", readings: [...readings, reading("codex", "weekly", NOW - 5 * MINUTE, used, NOW + 3 * DAY)] };
  };
  const roomy = runway(data(40));
  assert.equal(roomy.lines[0], "Codex weekly: about 30 hours of work left. You usually work about 6 hours before it resets on Saturday. Room to spare.");
  assert.equal(roomy.tone, "ok");
  assert.match(runway(data(87)).lines[0], /about 6\.5 hours of work left\. .* Tight\.$/);
  const out = runway(data(94));
  assert.equal(out.lines[0], "Codex weekly: about 3 hours of work left. You usually work about 6 hours before Saturday 12 PM. At that pace it runs out around Thursday 1 PM.");
  assert.equal(out.tone, "amber");
  // Under 14 days of history shows the hours alone.
  assert.equal(runway(data(40, WEEK)).lines[0], "Codex weekly: about 30 hours of work left. Still learning your week.");
  // A 5 hour window is too short for a rhythm.
  assert.ok(runway(both()).lines.includes("Claude Code 5 hour: about 1.5 hours of work left."));
  assert.equal(runway({ ...data(40), readings: [] }), null);
});

function mixData({ opusCost = 2, elsewhere = 50, sonnetHere = 10 } = {}) {
  const row = over => call({ source: "claude-code", input: 100000, output: 1000, at: NOW - DAY, ...over });
  return { now: NOW, project: "harbor-app", prices: PRICES, calls: [
    ...Array.from({ length: 40 }, (_, i) => row({ model: "claude-opus", cost: opusCost, agent: i < 5 ? "subagent" : "main" })),
    ...Array.from({ length: sonnetHere }, () => row({ model: "claude-sonnet", cost: 1 })),
    ...Array.from({ length: elsewhere }, () => row({ model: "claude-sonnet", cost: 1, project: "other" })),
  ] };
}

test("model mix reprices the priciest model's tokens on a cheaper model the user already runs", () => {
  const card = modelMix(mixData());
  assert.deepEqual(card.lines, [
    "Claude Code here: 89% of spend on claude-opus. The same tokens on claude-sonnet would cost about $16 instead of $80 at API prices.",
    "Subagents ran on claude-opus for $10. You already use claude-sonnet.",
    "Same tokens, different price. A cheaper model may need more tokens. Logs cannot show whether the cheaper model would have done the work as well.",
    "Based on 50 calls in 1 session over the last 30 days.",
  ]);
  // Under 50 calls on the cheaper model, under $5 here, or one model only: silent.
  assert.equal(modelMix(mixData({ elsewhere: 30 })), null);
  assert.equal(modelMix(mixData({ opusCost: 0.05, sonnetHere: 1 })), null);
  assert.equal(modelMix(mixData({ sonnetHere: 0 })), null);
  assert.equal(modelMix({ ...mixData(), project: null }), null);
  // The strip offers the cheaper model for subagents when the card fires.
  const data = both({ claude: { rise: 2, cost: 0.1, model: "claude-opus" }, claudeNow: [0, NOW + 3 * DAY], codexNow: [96, NOW + 3 * DAY] });
  assert.equal(autoPick({ ...data, prices: PRICES, calls: [...data.calls, ...mixData().calls] }).lines[0], "Claude Code with claude-opus, or claude-sonnet for subagents.");
});

function sessions(count, subagents = 10) {
  const calls = [];
  for (let s = 0; s < count; s++) {
    for (let i = 0; i < 40; i++) {
      calls.push(call({ source: "claude-code", agent: "main", session: `long-${s}`, input: (i + 1) * 5000, cost: 0.3, at: NOW - 20 * DAY + s * HOUR + i * MINUTE }));
    }
  }
  for (let i = 0; i < subagents; i++) calls.push(call({ source: "claude-code", agent: "subagent", session: `sub-${i}`, cost: 0.06, at: NOW - 20 * DAY + i * MINUTE }));
  return calls;
}

test("subagent handoff shows both costs and only says consider", () => {
  const card = handoff({ calls: sessions(5), project: "harbor-app", now: NOW });
  assert.deepEqual(card.lines, [
    "Long sessions here pass 100k tokens of context around call 21. After that each main call costs about $0.30. Subagent calls here cost about $0.06.",
    "Consider handing searches to subagents after about 21 calls.",
    "A subagent's result flows back into the main context, and subagents read files again. Logs show token counts, not whether the work got done faster.",
    "Based on 5 sessions with 30 or more main calls in the last 30 days, 5 of them past 100k tokens.",
  ]);
  assert.deepEqual(handoff({ calls: sessions(5), readings: [], project: "harbor-app", now: NOW }), card);
  assert.equal(handoff({ calls: sessions(4), project: "harbor-app", now: NOW }), null);
  // With no subagent use the context fact stands alone.
  const alone = handoff({ calls: sessions(5, 0), project: "harbor-app", now: NOW });
  assert.equal(alone.lines[0], "Long sessions here pass 100k tokens of context around call 21. After that each main call costs about $0.30.");
  assert.equal(alone.lines.length, 3);
  // A tool that does not mark subagents has nothing to compare.
  assert.equal(handoff({ calls: sessions(5).map(row => ({ ...row, agent: null })), project: "harbor-app", now: NOW }), null);
});

test("subagent handoff flags a nearly full window that subagents mostly used", () => {
  const data = both({ claude: { agent: "main" }, claudeNow: [90, NOW + 2 * HOUR] });
  data.readings.push(reading("claude", "5 hour", NOW - HOUR, 80, NOW + 2 * HOUR));
  data.calls.push(...sessions(5), call({ source: "claude-code", agent: "subagent", cost: 6, at: NOW - 30 * MINUTE }),
    call({ source: "claude-code", agent: "main", cost: 4, at: NOW - 20 * MINUTE }));
  const card = handoff(data);
  assert.ok(card.lines.includes("Subagents used 60% of this Claude Code window so far."));
  assert.equal(card.tone, "amber");
});

function breaks(count, ago = DAY) {
  const start = NOW - ago;
  const row = over => call({ source: "claude-code", model: "claude-opus", session: "a", cost: 2, ...over });
  return [row({ at: start, input: 200000, cached: 0 }),
    ...Array.from({ length: count }, (_, i) => row({ at: start + (i + 1) * 10 * MINUTE, input: 200000, cached: 0 })),
    // A warm return and a quick follow-up are not breaks.
    row({ at: start + 50 * MINUTE, input: 200000, cached: 190000 }), row({ at: start + 51 * MINUTE, input: 200000, cached: 0 }),
    // One-hour writes in a session that never paused.
    row({ session: "b", at: start, cacheWrite: 100000, cacheWrite1h: 100000, input: 100000 }),
    row({ session: "b", at: start + MINUTE, cacheWrite: 100000, cacheWrite1h: 100000, input: 100000 })];
}

test("cache waste prices cold restarts and unused one-hour writes", () => {
  const card = cacheWaste({ calls: breaks(3), project: "harbor-app", prices: PRICES, now: NOW });
  assert.deepEqual(card.lines, [
    "Coming back after breaks resent this project's context 3 times this week. That cost about $8.10 more than a warm cache at API prices.",
    "Breaks under an hour made up 3 of them. Finishing a step before a short break, or using the 1 hour cache, would keep it warm.",
    "One-hour cache writes in 1 session were never needed. They added $2.25.",
    "Based on 2 sessions this week, at each provider's published cache prices.",
  ]);
  assert.match(cacheWaste({ calls: breaks(3, 10 * DAY), project: "harbor-app", prices: PRICES, now: NOW }).lines[0], /3 times in the last 30 days\./);
  // Under 3 cold restarts, under 5 percent of spend, or models with no price: silent.
  assert.equal(cacheWaste({ calls: breaks(2), project: "harbor-app", prices: PRICES, now: NOW }), null);
  const dear = [...breaks(3), call({ source: "claude-code", session: "c", cost: 500, at: NOW - HOUR })];
  assert.equal(cacheWaste({ calls: dear, project: "harbor-app", prices: PRICES, now: NOW }), null);
  assert.equal(cacheWaste({ calls: breaks(3), project: "harbor-app", prices: {}, now: NOW }), null);
});

// The role table's models at round prices: each costs a fixed multiple of gpt-5 on every token.
const ROLE_PRICES = { ...PRICES, "gpt-5": { provider: "openai", input: 1, output: 10 },
  "gpt-6.2-sol": { provider: "openai", input: 2, output: 20 }, "gpt-6-luna": { provider: "openai", input: 0.1, output: 1 },
  "claude-sonnet-5-5": { provider: "anthropic", input: 2, output: 20 }, "claude-haiku-5-5": { provider: "anthropic", input: 0.5, output: 5 } };
const BANKED = { count: 2, credits: [{ type: "codexRateLimits", expiresAt: at(NOW + 7 * DAY) }, { type: "codexRateLimits", expiresAt: null }], observedAt: at(NOW) };
const REDEEM = "Redeem one with /usage in the Codex CLI, or in the Codex app under Settings > Usage & billing, once a limit it covers has less than 80% left.";

test("suggestions plan each tool from its room, usual session and the role table", () => {
  const { summary, tools } = suggestions({ ...both(), prices: ROLE_PRICES, resets: { codex: BANKED }, checking: true });
  assert.equal(summary, "For your next long task, Codex has the most room. About 30 hours of work at your usual pace before its weekly limit.");
  assert.deepEqual(tools.map(tool => tool.name), ["Claude Code", "Codex"]);
  const [claude, codex] = tools;
  // Claude Code's 5 hour window has 1.5 hours left and a usual session runs 2, so the session moves to Haiku until the reset.
  assert.equal(claude.pick, false);
  assert.equal(claude.answer, "Haiku 5.5 until 2:00 PM, then Sonnet 5.5");
  assert.deepEqual(claude.main, { head: "Haiku 5.5.", line: "/model claude-haiku-5-5",
    text: "Your usual session runs about 2 hours, and the 5 hour limit has about 1.5 hours of work left. Sonnet 5.5 again once it resets at 2:00 PM." });
  assert.deepEqual(claude.subagents, { head: "No.", text: "The whole session already runs on Haiku 5.5, so a subagent would save nothing." });
  // The prompt says where the limit stands and asks for nothing the plan does not: the whole session stays on one model.
  assert.equal(claude.prompt, "Follow this model plan for the task below, so my Claude Code limits last until they reset.\n"
    + "My 5 hour limit is 70% used and resets at 2:00 PM.\nWork without subagents until the 5 hour limit resets.\n\nTask:");
  assert.deepEqual(JSON.parse(claude.pins), { env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: "claude-haiku-5-5", ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-5-5",
    ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-5" } });
  assert.match(claude.notes[0].text, /Haiku 5\.5, Sonnet 5\.5 and Opus 5\.5 each have a 1M token window/);
  assert.equal(claude.estimate, "A session like your usual one runs about 2 hours. On this model it would cost about $8.00 at API prices and use about 20% of the 5 hour limit.");
  assert.deepEqual(claude.room, [{ name: "5 hour", text: "About 1.5 hours of work left at your usual pace." }]);
  assert.deepEqual(claude.resets, ["Free resets, when offered, show in Settings > Usage on claude.ai and in the Claude desktop app. Usage Harbor cannot see them."]);
  assert.equal(codex.pick, true);
  assert.equal(codex.answer, "GPT-6.2 Sol");
  assert.deepEqual(codex.main, { head: "GPT-6.2 Sol.", line: 'model = "gpt-6.2-sol"', text: "The Codex docs suggest it for everyday work such as editing code. Your usual session fits in the room left." });
  // Codex marks no subagents in these rows, so there is nothing to judge.
  assert.deepEqual(codex.subagents, { head: null, text: "Not enough long sessions in harbor-app to judge yet." });
  assert.equal(codex.estimate, "A session like your usual one runs about 2 hours. On this model it would cost about $16 at API prices and use about 8% of the weekly limit.");
  assert.deepEqual(codex.room, [{ name: "weekly", text: "About 30 hours of work left at your usual pace." }]);
  assert.deepEqual(codex.resets, ["2 banked resets. The first expires on December 9.", REDEEM]);
  assert.deepEqual(codex.roles.map(row => [row.work, row.name, row.line]), [
    ["Research and search", "GPT-6 Luna", 'model = "gpt-6-luna"\nmodel_reasoning_effort = "high"'],
    ["Architecture and planning", "GPT-6.2 Astra", 'model = "gpt-6.2-astra"'],
    ["Implementation", "GPT-6.2 Sol", 'model = "gpt-6.2-sol"'],
    ["Review", "GPT-6.2 Sol", 'model = "gpt-6.2-sol"\nmodel_reasoning_effort = "high"'],
  ]);
  // Each row's price is the list price of that exact id, and a model the list lacks says so instead of borrowing one.
  assert.deepEqual(codex.roles.map(row => row.price), [{ text: "$0.10 in, $1 out per 1M tokens", tier: null }, null,
    { text: "$2 in, $20 out per 1M tokens", tier: null }, { text: "$2 in, $20 out per 1M tokens", tier: null }]);
  // Codex takes full ids and efforts in a spawn request, so it needs no pins.
  assert.equal(codex.prompt, "Follow this model plan for the task below, so my Codex limits last until they reset.\n"
    + "My weekly limit is 40% used and resets Saturday 12:00 PM.\n"
    + "When you spawn a subagent, ask for the model and reasoning effort for its kind of work:\n- Research and search: gpt-6-luna, high effort\n"
    + "- Architecture and planning: gpt-6.2-astra\n- Implementation: gpt-6.2-sol\n- Review: gpt-6.2-sol, high effort\n\nTask:");
  assert.equal(codex.pins, null);
  assert.deepEqual(claude.roles.map(row => [row.line, row.own]), [["model: claude-haiku-5-5", false], ["model: claude-opus-5-5", false],
    ["model: claude-sonnet-5-5", false], ["model: claude-sonnet-5-5", true]]);
});

test("each role row shows the list price of its exact version, with the long prompt tier", () => {
  const { models } = require("../desktop/pricing.cjs").loadCatalog();
  const calls = [0, 1, 2, 3, 4, 5].map(i => call({ source: "claude-code", model: "claude-sonnet-5-5", session: `s${i % 2}`, at: NOW - HOUR + i * MINUTE }));
  const [claude] = suggestions({ calls, readings: [], prices: models, now: NOW, timeZone: "UTC", locale: "en-US" }).tools;
  // Checked against Anthropic's pricing page on 2 December 2026.
  assert.deepEqual(claude.roles.map(row => [row.name, row.price]), [
    ["Haiku 5.5", { text: "$0.10 in, $0.50 out per 1M tokens", tier: "Prompts over 100K tokens: $0.50 in, $2.50 out" }],
    ["Opus 5.5", { text: "$4 in, $20 out per 1M tokens", tier: null }],
    ["Sonnet 5.5", { text: "$2 in, $10 out per 1M tokens", tier: null }],
    ["Sonnet 5.5", { text: "$2 in, $10 out per 1M tokens", tier: null }],
  ]);
  // No limit reading: the prompt claims no limit, and without a verdict it only names a model per kind of work.
  assert.equal(claude.prompt, "Follow this model plan for the task below.\nWhen you start a subagent, set its model for its kind of work:\n"
    + "- Research and search: haiku (Haiku 5.5)\n- Architecture and planning: opus (Opus 5.5)\n- Implementation: sonnet (Sonnet 5.5)\n"
    + "- Review: sonnet (Sonnet 5.5)\n\nTask:");
});

test("a Copilot CLI card names Copilot's own ids, dates its monthly reset and says how the allowance comes back", () => {
  const { models } = require("../desktop/pricing.cjs").loadCatalog();
  // A week of two-hour sessions, a point of AI credits each, and a reset at the start of next month.
  const reset = Date.parse("2027-01-01T00:00:00.000Z");
  const { calls } = work("copilot", "copilot", "premium requests", WEEK, { cost: 1, rise: 1, model: "claude-sonnet-5.5", readingsFor: [] });
  const readings = WEEK.flatMap(ago => [reading("copilot", "premium requests", NOW - ago * DAY, 30, reset),
    reading("copilot", "premium requests", NOW - ago * DAY + 2 * HOUR, 31, reset)]);
  const plan = used => suggestions({ calls, readings: [...readings, reading("copilot", "premium requests", NOW - 5 * MINUTE, used, reset)],
    prices: models, now: NOW, timeZone: "UTC", locale: "en-US" });
  const { summary, tools: [copilot] } = plan(40);
  assert.equal(summary, "For your next long task, Copilot CLI has the most room. About 48 hours of work at your usual pace before its AI credits limit.");
  assert.equal(copilot.name, "Copilot CLI");
  assert.deepEqual(copilot.main, { head: "Claude Sonnet 5.5.", line: "/model claude-sonnet-5.5",
    text: "Copilot CLI's default model, which its reference names for general-purpose coding. Your usual session fits in the room left." });
  // Copilot's prices match the list for these ids, which test/roles.test.cjs checks against GitHub's page.
  assert.deepEqual(copilot.roles.map(row => [row.work, row.name, row.line, row.own, row.price.text, row.price.tier]), [
    ["Research and search", "GPT-6 Luna", "model: gpt-6-luna", true, "$0.10 in, $0.50 out per 1M tokens", "Prompts over 272K tokens: $0.20 in, $0.75 out"],
    ["Architecture and planning", "Claude Opus 5.5", "model: claude-opus-5.5", false, "$4 in, $20 out per 1M tokens", null],
    ["Implementation", "Claude Sonnet 5.5", "model: claude-sonnet-5.5", false, "$2 in, $10 out per 1M tokens", null],
    ["Review", "Claude Sonnet 5.5", "model: claude-sonnet-5.5", true, "$2 in, $10 out per 1M tokens", null],
  ]);
  // A reset a month away carries its date, since a weekday alone could name four of them.
  assert.equal(copilot.prompt, "Follow this model plan for the task below, so my Copilot CLI limits last until they reset.\n"
    + "My AI credits limit is 40% used and resets Friday, January 1 at 12:00 AM.\n"
    + "When you start a subagent, set its model for its kind of work:\n- Research and search: gpt-6-luna\n"
    + "- Architecture and planning: claude-opus-5.5\n- Implementation: claude-sonnet-5.5\n- Review: claude-sonnet-5.5\n\nTask:");
  assert.equal(copilot.pins, null);
  assert.deepEqual(copilot.notes.map(note => note.title), ["Supported AI models", "Models and pricing"]);
  assert.deepEqual(copilot.resets, ["Copilot's allowance comes back at the monthly reset. Before then, more room takes a plan upgrade or a budget for extra usage, which on Business and Enterprise seats you ask your admin for."]);
  // Past the first alert mark the card leads with the limit and its dated reset, then moves to GPT-6 Luna.
  const [tight] = plan(90).tools;
  assert.equal(tight.answer, "The AI credits limit is 90% used and resets Friday, January 1 at 12:00 AM. Use GPT-6 Luna until it resets.");
  assert.deepEqual(tight.main, { head: "GPT-6 Luna.", line: "/model gpt-6-luna",
    text: "It has the lowest price per token of the models below. Claude Sonnet 5.5 again once it resets Friday, January 1 at 12:00 AM." });
  // A limit that reads 100% used, as the bar rounds it, waits for the reset.
  assert.equal(plan(99.9).tools[0].answer, "The AI credits limit is 100% used and resets Friday, January 1 at 12:00 AM. Wait for the reset.");
  assert.match(planHeadroom({ calls, readings: [...readings, reading("copilot", "premium requests", NOW - 5 * MINUTE, 99.9, reset)], now: NOW,
    timeZone: "UTC", locale: "en-US", project: null }).lines.join(" "), /Resets Friday, January 1 at 12 AM\./);
});

test("sentences call Copilot's monthly window AI credits, as GitHub does, and readings keep the stored name", () => {
  // https://docs.github.com/en/copilot/get-started/plans calls it a monthly allowance of AI credits.
  const reset = Date.parse("2027-01-01T00:00:00.000Z");
  const { calls } = work("copilot", "copilot", "premium requests", WEEK, { cost: 1, rise: 1, model: "claude-sonnet-5.5", readingsFor: [] });
  const readings = WEEK.flatMap(ago => [reading("copilot", "premium requests", NOW - ago * DAY, 30, reset),
    reading("copilot", "premium requests", NOW - ago * DAY + 2 * HOUR, 31, reset)]);
  const data = used => ({ calls, readings: [...readings, reading("copilot", "premium requests", NOW - 5 * MINUTE, used, reset)],
    prices: ROLE_PRICES, now: NOW, timeZone: "UTC", locale: "en-US", project: null });
  const texts = used => {
    const { summary, tools: [copilot] } = suggestions(data(used));
    return [summary, copilot.answer, copilot.estimate, copilot.main.text, copilot.prompt, ...copilot.room.map(window => window.text),
      ...planHeadroom(data(used)).lines, ...runway(data(used)).lines].filter(Boolean);
  };
  // Room to spare, past the first alert mark, and too full to rank.
  for (const used of [40, 90, 99.9]) for (const line of texts(used)) assert.doesNotMatch(line, /premium requests/, line);
  assert.ok(texts(40).includes("Copilot CLI AI credits: about 48 hours of work left."));
  assert.match(suggestions(data(90)).tools[0].prompt, /\nWork without subagents until the AI credits limit resets\.\n/);
  // The limit bars find each window's room note by the stored name.
  assert.deepEqual(suggestions(data(40)).tools[0].room.map(window => window.name), ["premium requests"]);
});

test("suggestions hand searches to subagents only when main calls cost twice as much", () => {
  // Five long sessions from five days ago, with subagent calls at $0.06 or at $0.20.
  const recent = subagentCost => sessions(5).map(row => ({ ...row, cost: row.agent === "subagent" ? subagentCost : row.cost, at: at(Date.parse(row.at) + 15 * DAY) }));
  const [yes] = suggestions({ calls: recent(0.06), readings: [], prices: ROLE_PRICES, now: NOW, timeZone: "UTC", locale: "en-US" }).tools;
  assert.equal(yes.answer, "Sonnet 5.5, with Haiku 5.5 subagents for searches");
  assert.match(yes.prompt, /^Follow this model plan for the task below\.\nHand searches and research to subagents\.\nWhen you start a subagent/);
  assert.deepEqual(yes.subagents, { head: "Yes, for searches.", line: "model: claude-haiku-5-5",
    text: "Long sessions in harbor-app pass 100k tokens of context around call 21. After that a main call costs about $0.30 and a subagent call about $0.06." });
  // No limit reading: no room, no shares, and the documented default with nothing claimed about the room.
  assert.deepEqual(yes.main, { head: "Sonnet 5.5.", line: "/model claude-sonnet-5-5", text: "The Claude Code docs suggest it for most coding, and it costs less than Opus." });
  assert.equal(yes.estimate, "A session like your usual one runs under 1 hour. On these models it would cost about $24 at API prices.");
  assert.deepEqual(yes.room, []);
  const [no] = suggestions({ calls: recent(0.2), readings: [], prices: ROLE_PRICES, now: NOW, timeZone: "UTC", locale: "en-US" }).tools;
  assert.equal(no.answer, "Sonnet 5.5");
  assert.doesNotMatch(no.prompt, /Hand searches/);
  assert.deepEqual(no.subagents, { head: "No.",
    text: "After call 21 in harbor-app, a main call costs about $0.30 and a subagent call about $0.20, so handing work off would save little." });
});

test("suggestions hold up on a ledger with 200,000 calls and readings of one tool", () => {
  const calls = Array.from({ length: 200000 }, (_, i) => call({ session: `s${i % 500}`, at: NOW - 20 * DAY + i * 8000 }));
  const readings = Array.from({ length: 200000 }, (_, i) => reading("codex", "weekly", NOW - 6 * DAY + i * 2500, i / 4000, NOW + DAY));
  const [codex] = suggestions({ calls, readings, prices: ROLE_PRICES, now: NOW, timeZone: "UTC", locale: "en-US" }).tools;
  assert.equal(codex.source, "codex");
});

test("suggestions stay quiet when data is thin", () => {
  assert.deepEqual(suggestions({ calls: [], readings: [], now: NOW, timeZone: "UTC", locale: "en-US" }), {
    summary: "Usage Harbor needs a few hours of use with limit readings to compare plans.", tools: [], until: Infinity });
  // Two short Codex sessions: a card with the documented default and no estimate, verdict or resets yet.
  const calls = [0, 1, 2, 3, 4, 5].map(i => call({ session: `s${i % 2}`, at: NOW - HOUR + i * MINUTE }));
  const [codex] = suggestions({ calls, readings: [], prices: ROLE_PRICES, now: NOW, timeZone: "UTC", locale: "en-US" }).tools;
  assert.equal(codex.answer, "GPT-6.2 Sol");
  assert.equal(codex.estimate, null);
  assert.deepEqual(codex.subagents, { head: null, text: "Not enough long sessions in harbor-app to judge yet." });
  assert.deepEqual(codex.resets, ["Banked resets show here once the Codex check is on in Sources and settings."]);
  const banked = resets => suggestions({ calls, readings: [], now: NOW, timeZone: "UTC", locale: "en-US", resets: { codex: resets }, checking: true }).tools[0].resets;
  assert.deepEqual(banked(null), ["Banked resets show here after the next Codex check."]);
  assert.deepEqual(banked({ count: 0, credits: [], observedAt: at(NOW) }), ["No banked resets right now."]);
  // The count alone when Codex lists no credits, and an expired credit is not named.
  assert.deepEqual(banked({ count: 1, credits: null, observedAt: at(NOW) }), ["1 banked reset.", REDEEM]);
  assert.deepEqual(banked({ count: 1, credits: [{ type: "unknown", expiresAt: null }], observedAt: at(NOW) }), ["1 banked reset. It does not expire.", REDEEM]);
  assert.deepEqual(banked({ count: 1, credits: [{ type: "unknown", expiresAt: at(NOW - DAY) }], observedAt: at(NOW) }), ["1 banked reset.", REDEEM]);
  // Use since a reading over 30 minutes old means no hours for that window.
  const stale = both();
  stale.readings = stale.readings.map(r => r.source === "codex" && r.at === at(NOW - 5 * MINUTE) ? { ...r, at: at(NOW - 2 * HOUR) } : r);
  stale.calls.push(call({ at: NOW - HOUR }));
  assert.deepEqual(suggestions({ ...stale, prices: ROLE_PRICES }).tools[1].room, [{ name: "weekly", text: "The reading is over 30 minutes old, so no hours are worked out." }]);
});

// Claude Code's seats as main passes them, the default account first, then the account of a folder beside it.
const WORK_DIR = "/Users/me/.claude-work";
const SEATS = { claude: [{ seat: "s-home", isDefault: true, label: "default", dir: null, account: null },
  { seat: "s-work", isDefault: false, label: "work", dir: WORK_DIR, account: null }] };
const seatReading = (seat, used, resetsAt) => ({ ...reading("claude", "5 hour", NOW - 5 * MINUTE, used, resetsAt), seat, mine: seat === "s-home" });
const START = { posix: `CLAUDE_CONFIG_DIR='${WORK_DIR}' claude --model claude-sonnet-5-5`,
  powershell: `& { $old = $env:CLAUDE_CONFIG_DIR; try { $env:CLAUDE_CONFIG_DIR = '${WORK_DIR}'; claude --model claude-sonnet-5-5 } finally { $env:CLAUDE_CONFIG_DIR = $old } }` };

test("past the first alert mark a card leads with the limit, with no history needed", () => {
  // One reading and no calls at all.
  const one = (used, mark) => suggestions({ calls: [], readings: [reading("claude", "5 hour", NOW - 5 * MINUTE, used, NOW + 2 * HOUR)],
    prices: ROLE_PRICES, now: NOW, timeZone: "UTC", locale: "en-US", mark }).tools[0];
  const cheap = one(99);
  assert.equal(cheap.answer, "The 5 hour limit is 99% used and resets at 2:00 PM. Use Haiku 5.5 until it resets.");
  assert.deepEqual(cheap.main, { head: "Haiku 5.5.", line: "/model claude-haiku-5-5",
    text: "It has the lowest price per token of the models below. Sonnet 5.5 again once it resets at 2:00 PM." });
  assert.deepEqual(cheap.subagents, { head: "No.", text: "The whole session already runs on Haiku 5.5, so a subagent would save nothing." });
  // The prompt says where the limit stands and never that the plan makes it last.
  assert.equal(cheap.prompt, "Follow this model plan for the task below.\nMy 5 hour limit is 99% used and resets at 2:00 PM.\n"
    + "Work without subagents until the 5 hour limit resets.\n\nTask:");
  const full = one(100);
  assert.equal(full.answer, "The 5 hour limit is 100% used and resets at 2:00 PM. Wait for the reset.");
  assert.deepEqual(full.main, { head: "Wait for the reset.", text: "Sonnet 5.5 again once it resets at 2:00 PM." });
  assert.deepEqual(full.subagents, { head: "No.", text: "Subagents draw on the same limit, so they would not make it last." });
  assert.doesNotMatch(full.prompt, /last/);
  // A weekly limit past the mark too keeps the usual model away until it resets as well, so that later reset is named.
  const both = suggestions({ calls: [], readings: [reading("claude", "5 hour", NOW - 5 * MINUTE, 99, NOW + 2 * HOUR),
    reading("claude", "weekly", NOW - 5 * MINUTE, 95, NOW + 50 * HOUR)], prices: ROLE_PRICES, now: NOW, timeZone: "UTC", locale: "en-US" }).tools[0];
  assert.equal(both.main.text, "It has the lowest price per token of the models below. Sonnet 5.5 again once it resets Friday 2:00 PM.");
  // The mark is the first one set in Settings.
  assert.equal(one(85, 90).answer, "Sonnet 5.5");
  assert.match(one(79).prompt, /, so my Claude Code limits last until they reset\./);
});

test("suggestions plan each seat, show the one with the most room and point a full seat to another folder", () => {
  const data = (home, work) => ({ calls: [], readings: [seatReading("s-home", home, NOW + 2 * HOUR), seatReading("s-work", work, NOW + 4 * HOUR)],
    prices: ROLE_PRICES, now: NOW, timeZone: "UTC", locale: "en-US", seats: SEATS });
  const { tools: [claude], until } = suggestions(data(99, 30));
  assert.equal(claude.seat, "s-work");
  assert.deepEqual(claude.plans.map(plan => plan.seat), ["s-home", "s-work"]);
  const [home, work] = claude.plans;
  assert.equal(home.answer, "The 5 hour limit is 99% used and resets at 2:00 PM. Switch to the work folder, which has used 30% of its 5 hour limit.");
  assert.deepEqual(home.main, { head: "Sonnet 5.5, in the work folder.", text: "The line below starts Claude Code there.", start: START });
  assert.equal(home.estimate, null);
  assert.doesNotMatch(home.prompt, /last/);
  // The work folder's own lines start the tool there, through its folder variable.
  assert.equal(work.answer, "Sonnet 5.5");
  assert.deepEqual(work.main.start, START);
  assert.equal(work.main.line, undefined);
  assert.match(work.prompt, /^Follow this model plan for the task below, so my Claude Code limits last until they reset\.\nMy 5 hour limit is 30% used and resets at 4:00 PM\.\n/);
  // A full added folder points back to the default one, which needs no variable.
  assert.deepEqual(suggestions(data(30, 99)).tools[0].plans[1].main, { head: "Sonnet 5.5, in the default folder.", text: "The line below starts Claude Code there.",
    start: { posix: "claude --model claude-sonnet-5-5", powershell: "claude --model claude-sonnet-5-5" } });
  // The most room is under the mark and least used. A tie keeps the default account.
  const shown = (home, work) => suggestions(data(home, work)).tools[0].seat;
  assert.equal(shown(50, 30), "s-work");
  assert.equal(shown(30, 30), "s-home");
  assert.equal(shown(85, 95), "s-home");
  // With no new row the plans change when the first window resets.
  assert.equal(until, NOW + 2 * HOUR);
});

test("repricing charges the long prompt price once a prompt passes the tier", () => {
  const { models } = require("../desktop/pricing.cjs").loadCatalog();
  const row = over => call({ source: "claude-code", input: 150000, output: 1000, at: NOW - DAY, ...over });
  const calls = [...Array.from({ length: 60 }, () => row({ model: "claude-sonnet-5-5", cost: 0.31 })), row({ model: "claude-haiku-5-5", input: 1000, cost: 0.01 }),
    ...Array.from({ length: 60 }, () => row({ model: "claude-haiku-5-5", project: "other", cost: 0.08 }))];
  // Haiku 5.5 costs $0.50 in and $2.50 out past 100K tokens, so each 150K call is $0.0775 there, not $0.0155.
  assert.equal(modelMix({ calls, project: "harbor-app", prices: models, now: NOW }).lines[0],
    "Claude Code here: 100% of spend on claude-sonnet-5-5. The same tokens on claude-haiku-5-5 would cost about $4.65 instead of $19 at API prices.");
});

test("cache waste keeps OpenAI's cache 30 minutes from GPT-5.5 on and 10 minutes before", () => {
  // From https://developers.openai.com/api/docs/guides/prompt-caching, read 2 December 2026.
  const prices = { "gpt-6.2-sol": { provider: "openai", input: 2, output: 20, cacheRead: 0.2 }, "gpt-5": { provider: "openai", input: 1.25, output: 10, cacheRead: 0.125 },
    "gpt-5.5": { provider: "openai", input: 1.25, output: 10, cacheRead: 0.125 } };
  const gaps = (model, minutes) => Array.from({ length: 4 }, (_, i) => call({ model, input: 400000, at: NOW - DAY + i * minutes * MINUTE }));
  const waste = (model, minutes) => cacheWaste({ calls: gaps(model, minutes), project: "harbor-app", prices, now: NOW });
  assert.equal(waste("gpt-6.2-sol", 15), null);
  assert.equal(waste("gpt-5.5", 15), null);
  assert.match(waste("gpt-6.2-sol", 35).lines[0], /3 times this week\. That cost about \$2\.16 more/);
  assert.match(waste("gpt-5", 15).lines[0], /3 times this week\. That cost about \$1\.35 more/);
});

test("no card names a quality winner", () => {
  const data = both();
  const cards = [planHeadroom(data), autoPick(data), runway(data), modelMix(mixData()), handoff({ calls: sessions(5), project: "harbor-app", now: NOW }),
    cacheWaste({ calls: breaks(3), project: "harbor-app", prices: PRICES, now: NOW })];
  for (const card of cards) {
    assert.deepEqual(Object.keys(card).filter(key => key !== "pick"), ["id", "title", "lines", "tone"]);
    for (const line of card.lines) assert.doesNotMatch(line, /\b(better|best|smarter|faster model|should|recommend|routine)\b/i);
  }
  const plan = suggestions({ ...data, prices: ROLE_PRICES, resets: { codex: BANKED } });
  const words = [plan.summary, ...plan.tools.flatMap(tool => [tool.answer, tool.estimate, tool.main.text, tool.subagents.text,
    ...tool.room.map(window => window.text), ...tool.resets, ...tool.roles.map(row => row.note)])].filter(Boolean);
  for (const line of words) assert.doesNotMatch(line, /\b(better|best|smarter|faster model|should|recommend|routine)\b/i);
});

test("the planning range controls both the data and its label", () => {
  const { readFileSync } = require("node:fs");
  const { createRequire } = require("node:module");
  const vm = require("node:vm");
  const path = require.resolve("../desktop/planner.cjs");
  const source = readFileSync(path, "utf8");
  assert.match(source, /const PLAN_DAYS = 30;/);
  const module = { exports: {} };
  vm.runInNewContext(source.replace("const PLAN_DAYS = 30;", "const PLAN_DAYS = 2;"), { module, require: createRequire(path), Intl });
  const data = mixData();
  assert.match(module.exports.modelMix(data).lines.at(-1), /last 2 days/);
  assert.equal(module.exports.modelMix({ ...data, calls: data.calls.map(row => ({ ...row, at: at(NOW - 3 * DAY) })) }), null);
});

test("planner uses the shared limit source map", () => {
  const { readFileSync } = require("node:fs");
  const { createRequire } = require("node:module");
  const vm = require("node:vm");
  const path = require.resolve("../desktop/planner.cjs");
  const source = readFileSync(path, "utf8");
  const shared = { claude: "fixture-tool" };
  const load = createRequire(path);
  const module = { exports: {} };
  vm.runInNewContext(source + "\nmodule.exports.testSources = LIMIT_SOURCES;", { module, Intl,
    require: name => name === "./sources.cjs" ? { SOURCES: [], LIMIT_SOURCES: shared } : load(name) });
  assert.equal(module.exports.testSources, shared);
});
