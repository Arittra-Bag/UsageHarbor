"use strict";

const { limitName } = require("./alerts.cjs");
const { money } = require("./money.cjs");

// Stands for numbers the person typed, which say nothing about subagents.
const OWN = "own";
const known = value => Number.isFinite(value) && value >= 0;
// Below 100, a reading never rounds up to a full limit.
const shown = percent => percent < 100 ? Math.min(99, Math.round(percent)) : Math.round(percent);

// The parts of a run's cost and what is left as money, with enough decimals that the figures shown agree with over,
// which says whether the parts add up to more than is left.
function amounts(parts, left, over) {
  let shown;
  for (let digits = 2; digits <= 10; digits++) {
    const format = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: digits });
    shown = [...parts, left].map(value => digits === 2 ? money(value) : format.format(value));
    const read = shown.map(text => Number(text.replace(/[$,]/g, "")));
    if (read.slice(0, -1).reduce((sum, value) => sum + value, 0) - read.at(-1) > 1e-11 === over) break;
  }
  return shown;
}

// Whether a planned run is likely to stay inside a relay app's daily cap or a plan's limit. It only advises.
// "fits" needs every number to be known. Anything missing or old gives "unknown".
// subagents is what they added in the usual session, as starting gives it, null for none, or OWN for typed numbers.
function preflight(estimate, target, subagents = null) {
  if (target?.kind === "relay") return relay(estimate, target, subagents);
  if (target?.kind === "plan") return plan(target);
  return { answer: "unknown", reasons: ["There is no cap or limit to check against."] };
}

function relay(estimate, { client, cap, spent, unpriced, uncounted, off }, subagents) {
  const unknown = reason => ({ answer: "unknown", reasons: [reason] });
  if (estimate?.status !== "estimated" || !known(estimate.high)) return unknown(estimate?.reason || "There is no cost estimate for this run.");
  if (off) return unknown(off);
  if (cap == null) return unknown(`${client} has no daily limit set.`);
  if (!known(cap) || !known(spent)) return unknown(`What ${client} has left of its daily limit is not known.`);
  const left = cap - spent;
  // The relay stops an app once its spend reaches the cap, so even a free run would be refused.
  if (left <= 0) {
    return { answer: "may not fit", reasons: [`${client} has already spent ${money(spent)} of its ${money(cap)} daily limit in the last 24 hours.`] };
  }
  const added = subagents !== OWN && known(subagents?.cost) ? [subagents.cost] : [];
  const parts = [estimate.high, ...added];
  // Subtracting dollars leaves tiny float errors, which must not turn an exact fit into a miss.
  const over = parts.reduce((sum, part) => sum + part, 0) - left > 1e-9;
  const shownParts = amounts(parts, left, over);
  const rest = shownParts.pop();
  const [high, agents] = shownParts;
  const compared = `The high estimate of ${high}${agents ? `, plus ${agents} for the subagents in your usual session,` : ""} is ${over ? "more than" : "within"} the ${rest} left of the ${money(cap)} daily limit for ${client}.`;
  const own = subagents === OWN ? ["These are your own numbers, so subagents are not included."] : [];
  if (over) return { answer: "may not fit", reasons: [compared, ...own] };
  if (!known(unpriced) || !known(uncounted)) return { answer: "unknown", reasons: [compared, "Whether every call in the last 24 hours has a price is not known.", ...own] };
  const missing = [[unpriced, "price"], [uncounted, "token count"]].filter(([calls]) => calls > 0)
    .map(([calls, what]) => `${calls} ${calls === 1 ? "call" : "calls"} in the last 24 hours ${calls === 1 ? "has" : "have"} no ${what}, so less may be left.`);
  if (subagents?.unpriced > 0) {
    missing.push(`${subagents.unpriced} subagent ${subagents.unpriced === 1 ? "call" : "calls"} in your usual session ${subagents.unpriced === 1 ? "has" : "have"} no price, so the run may cost more.`);
  }
  return { answer: missing.length ? "unknown" : "fits", reasons: [compared, ...missing, ...own] };
}

function plan({ name, percent, fresh }) {
  const size = "A plan's size in dollars is not published, so this estimate cannot be compared with it.";
  if (!known(percent)) return { answer: "unknown", reasons: [`There is no reading for the ${name} limit.`, size] };
  if (fresh !== true) return { answer: "unknown", reasons: [`The last reading of the ${name} limit was ${shown(percent)}% used, but it is old.`, size] };
  const reading = `The ${name} limit is ${shown(percent)}% used.`;
  return percent >= 100 ? { answer: "may not fit", reasons: [reading] } : { answer: "unknown", reasons: [reading, size] };
}

// Everything a run can be checked against: each app that used the relay, and each plan limit with a live reading.
function targets(ledger, now, off) {
  const relays = ledger.relayApps(now).map(app => ({ id: `relay:${app.client}`, kind: "relay", ...app, off }));
  const plans = Object.entries(ledger.limits(now)).flatMap(([source, limit]) => (limit?.bySeat ?? []).flatMap(({ seat, windows, usedSince }) =>
    // More use after a reading makes it old, as on Overview.
    windows.filter(window => known(window.usedPercent)).map(window => ({ id: `plan:${source}:${seat ?? ""}:${window.name}`, kind: "plan", source, seat,
      name: limitName(window.name), percent: window.usedPercent, resetsAt: window.resetsAt, fresh: !usedSince }))));
  return [...relays, ...plans];
}

// Whether a request still holds the usual session's numbers as the window was given them.
const unedited = (request, start) => Boolean(request && start)
  && ["model", "calls", "input", "cached", "cacheWrite", "cacheWrite1h"].every(name => request[name] === start[name])
  && ["low", "middle", "high"].every(name => request.output?.[name] === start.output[name]);

// picked is a target's id. A single target is used only when nothing was picked, so it never stands in for a pick that
// is gone. target is null while one still has to be chosen. relayOff says why the relay takes no calls, if it takes none.
// request is what the estimate was made from and start the usual session last given to the window.
function runCheck(estimate, picked, ledger, { now = new Date(), relayOff = null, request = null, start = null } = {}) {
  const all = targets(ledger, now, relayOff);
  const target = (picked ? all.find(item => item.id === picked) : all.length === 1 ? all[0] : null) ?? null;
  return { targets: all, target, gone: Boolean(picked && !target), ...(target && preflight(estimate, target, unedited(request, start) ? start.subagents : OWN)) };
}

module.exports = { preflight, runCheck };
