"use strict";
const { isMainThread, parentPort, Worker, workerData } = require("node:worker_threads");

function readSnapshot({ filename, options, includeSources }) {
  const { DatabaseSync } = require("node:sqlite");
  const { openLedger } = require("./ledger.cjs");
  const { sessionsWithContext } = require("./context-fill.cjs");
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    // The writer can commit in WAL while these queries keep reading the same snapshot.
    db.exec("BEGIN");
    const ledger = openLedger(null, { database: db });
    const report = ledger.report({ ...options, windowDetails: true, contextFill: sessionsWithContext });
    const counts = includeSources ? { at: Date.now(), rows: ledger.sources() } : null;
    db.exec("COMMIT");
    return { report, counts };
  } finally {
    db.close();
  }
}

function createLedgerSnapshots(filename) {
  const script = __filename.replace(/app\.asar(?=[\\/]|$)/, "app.asar.unpacked");
  const closedError = () => new Error("The ledger snapshot reader is closed.");
  let closed = false;
  let active;
  let queue = Promise.resolve();
  let cached = { at: 0, rows: [] };

  function read(options) {
    // An import can invalidate counts while this request waits or reads. Only later requests use the new cache.
    const counts = cached;
    const job = queue.then(async () => {
      if (closed) throw closedError();
      // Check at dispatch so a burst of requests only does one grouped count.
      const includeSources = Date.now() - counts.at > 10000;
      const result = await new Promise((resolve, reject) => {
        const worker = new Worker(script, { workerData: { filename, options, includeSources } });
        active = worker;
        let snapshot, failure;
        worker.once("message", value => { snapshot = value; });
        worker.once("error", error => { failure = error; });
        worker.once("exit", code => {
          active = null;
          if (closed) reject(closedError());
          else if (failure || code || !snapshot) reject(failure ?? new Error(`The ledger snapshot worker stopped (code ${code}).`));
          else resolve(snapshot);
        });
      });
      if (result.counts) Object.assign(counts, result.counts);
      return { report: result.report, sources: counts.rows };
    });
    queue = job.catch(() => {});
    return job;
  }

  return {
    read,
    invalidateSources() { cached = { at: 0, rows: [] }; },
    close() { closed = true; return active?.terminate(); },
  };
}

if (!isMainThread && require.main === module) parentPort.postMessage(readSnapshot(workerData));

module.exports = { createLedgerSnapshots };
