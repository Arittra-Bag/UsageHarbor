"use strict";

const { limitName } = require("./alerts.cjs");
const { money } = require("./money.cjs");

const known = value => Number.isFinite(value) && value >= 0;
// Below 100, a reading never rounds up to a full limit.
const shown = percent => percent < 100 ? Math.min(99, Math.round(percent)) : Math.round(percent);

// Two different amounts as money, with enough decimals to tell them apart.
function apart(a, b) {
  let shown = [a, b].map(money);
  for (let digits = 3; shown[0] === shown[1] && digits <= 10; digits++) {
    const format = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: digits });
    shown = [a, b].map(value => format.format(value));
  }
  return shown;
}

// Whether a planned run is likely to stay inside a relay app's daily cap or a plan's limit. It only advises.
// "fits" needs every number to be known. Anything missing or old gives "unknown".
function preflight(estimate, target) {
  if (target?.kind === "relay") return relay(estimate, target);
  if (target?.kind === "plan") return plan(target);
  return { answer: "unknown", reasons: ["There is no cap or limit to check against."] };
}

function relay(estimate, { client, cap, spent, unpriced, uncounted, off }) {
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
  const room = amount => `${amount} left of the ${money(cap)} daily limit for ${client}`;
  // Subtracting dollars leaves tiny float errors, which must not turn an exact fit into a miss.
  if (estimate.high - left > 1e-9) {
    const [high, rest] = apart(estimate.high, left);
    return { answer: "may not fit", reasons: [`The high estimate of ${high} is more than the ${room(rest)}.`] };
  }
  const within = `The high estimate of ${money(estimate.high)} is within the ${room(money(left))}.`;
  if (!known(unpriced) || !known(uncounted)) return { answer: "unknown", reasons: [within, "Whether every call in the last 24 hours has a price is not known."] };
  const missing = [[unpriced, "price"], [uncounted, "token count"]].filter(([calls]) => calls > 0)
    .map(([calls, what]) => `${calls} ${calls === 1 ? "call" : "calls"} in the last 24 hours ${calls === 1 ? "has" : "have"} no ${what}, so less may be left.`);
  return { answer: missing.length ? "unknown" : "fits", reasons: [within, ...missing] };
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

// picked is a target's id. A single target is used only when nothing was picked, so it never stands in for a pick that
// is gone. target is null while one still has to be chosen. relayOff says why the relay takes no calls, if it takes none.
function runCheck(estimate, picked, ledger, { now = new Date(), relayOff = null } = {}) {
  const all = targets(ledger, now, relayOff);
  const target = (picked ? all.find(item => item.id === picked) : all.length === 1 ? all[0] : null) ?? null;
  return { targets: all, target, gone: Boolean(picked && !target), ...(target && preflight(estimate, target)) };
}

module.exports = { preflight, runCheck };
