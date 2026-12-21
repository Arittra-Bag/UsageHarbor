"use strict";

// What the cost estimate and the workload forecast start from: the usual session of the last days. On a very large ledger
// that takes seconds, so both cards share one read, the app gets a turn between its parts, and the answers are kept until
// the ledger or the price list changes. Prices the owner types are saved in the ledger, so they count as a change to it.
const { usualTool } = require("./estimate.cjs");
const { startingStages } = require("./workload.cjs");

// The range moves on all the time. Once its oldest call has left it, answers older than this are worked out again.
const EDGE = 5 * 60000;

function plannerStart({ days, ledger, prices, now = Date.now }) {
  const range = days * 86400000;
  let kept = null;
  return () => {
    const at = now();
    const { price, catalog } = prices();
    const changes = ledger.changes();
    // A clock set back brings older calls into the range again.
    if (kept && kept.changes === changes && kept.catalog === catalog && at >= kept.at && at < kept.until) return kept;
    const mine = kept = { changes, catalog, at, until: Infinity };
    const usual = ledger.plannerCalls(new Date(at - range).toISOString()).then(calls => {
      if (calls.length) mine.until = Math.max(at + EDGE, Date.parse(calls[0].at) + range);
      return usualTool(calls, price);
    });
    // Only the answers are kept, never the calls they came from.
    mine.estimate = usual.then(found => ({ days, tool: found?.tool ?? null, accounts: found?.accounts ?? 0, start: found?.start ?? null }));
    mine.workload = usual.then(async found => {
      await new Promise(resolve => setImmediate(resolve));
      return { days, tool: found?.tool ?? null, accounts: found?.accounts ?? 0, start: found && startingStages(found.rows, { price, catalog }) };
    });
    // The card that asked shows the error. A read that failed is tried again on the next visit.
    mine.estimate.catch(() => { if (kept === mine) kept = null; });
    mine.workload.catch(() => {});
    return mine;
  };
}

module.exports = { plannerStart };
