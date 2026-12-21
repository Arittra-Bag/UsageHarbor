"use strict";

// What the cost estimate and the workload forecast start from: the usual session of the last days. On a very large ledger
// that takes seconds, so both cards share one read, the app gets a turn between its parts, and the answers are kept until
// the ledger, the prices or the day change. Prices the owner types are in the ledger.
const { usualTool } = require("./estimate.cjs");
const { startingStages } = require("./workload.cjs");

function plannerStart({ days, ledger, prices, now = Date.now }) {
  let kept = null;
  return () => {
    const key = [ledger.changes(), prices().catalog, new Date(now()).toDateString()];
    if (kept && key.every((part, i) => part === kept.key[i])) return kept;
    const usual = ledger.plannerCalls(new Date(now() - days * 86400000).toISOString()).then(usualTool);
    // Only the answers are kept, never the calls they came from.
    const mine = kept = { key,
      estimate: usual.then(found => ({ days, tool: found?.tool ?? null, start: found?.start ?? null })),
      workload: usual.then(async found => {
        await new Promise(resolve => setImmediate(resolve));
        return { days, tool: found?.tool ?? null, start: found && startingStages(found.rows, prices()) };
      }) };
    // The card that asked shows the error. A read that failed is tried again on the next visit.
    mine.estimate.catch(() => { if (kept === mine) kept = null; });
    mine.workload.catch(() => {});
    return mine;
  };
}

module.exports = { plannerStart };
