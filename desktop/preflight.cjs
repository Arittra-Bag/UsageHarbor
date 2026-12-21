"use strict";

const { money } = require("./money.cjs");

const known = value => Number.isFinite(value) && value >= 0;
// Below 100, a reading never rounds up to a full limit.
const shown = percent => percent < 100 ? Math.min(99, Math.round(percent)) : Math.round(percent);

// Whether a planned run is likely to stay inside a relay app's daily cap or a plan's limit. It only advises.
// "fits" needs every number to be known. Anything missing or old gives "unknown".
function preflight(estimate, target) {
  if (target?.kind === "relay") return relay(estimate, target);
  if (target?.kind === "plan") return plan(target);
  return { answer: "unknown", reasons: ["There is no cap or limit to check against."] };
}

function relay(estimate, { client, cap, spent, unpriced }) {
  const unknown = reason => ({ answer: "unknown", reasons: [reason] });
  if (estimate?.status !== "estimated" || !known(estimate.high)) return unknown(estimate?.reason || "There is no cost estimate for this run.");
  if (cap == null) return unknown(`${client} has no daily cap set.`);
  if (!known(cap) || !known(spent)) return unknown(`What ${client} has left of its daily cap is not known.`);
  const left = cap - spent;
  // The relay stops an app once its spend reaches the cap, so even a free run would be refused.
  if (left <= 0) {
    return { answer: "may not fit", reasons: [`${client} has already spent ${money(spent)} of its ${money(cap)} daily cap in the last 24 hours.`] };
  }
  const room = `${money(left)} left of the ${money(cap)} daily cap for ${client}`;
  // Subtracting dollars leaves tiny float errors, which must not turn an exact fit into a miss.
  if (estimate.high - left > 1e-9) return { answer: "may not fit", reasons: [`The high estimate of ${money(estimate.high)} is more than the ${room}.`] };
  const within = `The high estimate of ${money(estimate.high)} is within the ${room}.`;
  if (unpriced === 0) return { answer: "fits", reasons: [within] };
  return { answer: "unknown", reasons: [within, !known(unpriced) ? "Whether every call in the last 24 hours has a price is not known."
    : `${unpriced} ${unpriced === 1 ? "call" : "calls"} in the last 24 hours ${unpriced === 1 ? "has" : "have"} no price, so less may be left.`] };
}

function plan({ name, percent, fresh }) {
  const size = "A plan's size in dollars is not published, so this estimate cannot be compared with it.";
  if (!known(percent)) return { answer: "unknown", reasons: [`There is no reading for the ${name} limit.`, size] };
  if (fresh !== true) return { answer: "unknown", reasons: [`The last reading of the ${name} limit was ${shown(percent)}% used, but it is old.`, size] };
  const reading = `The ${name} limit is ${shown(percent)}% used.`;
  return percent >= 100 ? { answer: "may not fit", reasons: [reading] } : { answer: "unknown", reasons: [reading, size] };
}

module.exports = { preflight };
