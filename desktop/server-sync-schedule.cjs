"use strict";

const MINUTE = 60000;
const FIXED_MINUTES = { "5min": 5, "30min": 30, hour: 60, manual: 0 };
const validServerSyncPace = value => typeof value === "string" && (value === "auto" || Object.hasOwn(FIXED_MINUTES, value));
const serverSyncPace = value => validServerSyncPace(value) ? value : "auto";
const autoSyncMinutes = server => !server.error && server.files > 0 ? 5 : 30;

function createServerSyncSchedule({ pace, copy, getServer, onChange, onError }) {
  const waiting = new Map();
  const running = new Map();
  const timers = new Map();
  let closed = false;

  function cancelTimer(id) {
    clearTimeout(timers.get(id));
    timers.delete(id);
  }

  function arm(id) {
    if (closed || pace === "manual" || waiting.has(id) || running.has(id)) return;
    const server = getServer(id);
    if (!server) return;
    const minutes = pace === "auto" ? autoSyncMinutes(server) : FIXED_MINUTES[pace];
    const timer = setTimeout(() => {
      timers.delete(id);
      runInBackground(id, true);
    }, minutes * MINUTE);
    timer.unref();
    timers.set(id, timer);
  }

  async function finish(id, job) {
    try {
      await copy(id);
      job.resolve();
    } catch (error) {
      job.reject(error);
    } finally {
      running.delete(id);
      arm(id);
      drain();
      onChange();
    }
  }

  function drain() {
    while (!closed && waiting.size && running.size < 4) {
      const [id, job] = waiting.entries().next().value;
      waiting.delete(id);
      running.set(id, job);
      void finish(id, job);
    }
  }

  function request(id, automatic = false) {
    if (closed || (automatic && pace === "manual")) return Promise.resolve();
    const queued = waiting.get(id);
    const current = queued ?? running.get(id);
    if (current) {
      // A click keeps a waiting sync even if automatic sync is turned off before its turn.
      if (queued && !automatic) queued.automatic = false;
      return current.promise;
    }
    cancelTimer(id);
    const job = { ...Promise.withResolvers(), automatic };
    waiting.set(id, job);
    drain();
    onChange();
    return job.promise;
  }

  function runInBackground(id, automatic = false) {
    void request(id, automatic).catch(onError);
  }

  function remove(id) {
    cancelTimer(id);
    waiting.get(id)?.resolve();
    waiting.delete(id);
  }

  return {
    start: ids => { for (const id of ids) runInBackground(id, true); },
    request,
    runInBackground,
    has: id => running.has(id) || waiting.has(id),
    remove,
    setPace(value, ids) {
      if (value === pace) return;
      pace = value;
      for (const id of ids) {
        cancelTimer(id);
        if (waiting.get(id)?.automatic) remove(id);
        arm(id);
      }
    },
    close() {
      closed = true;
      for (const id of timers.keys()) cancelTimer(id);
      for (const id of waiting.keys()) remove(id);
    },
  };
}

module.exports = { autoSyncMinutes, createServerSyncSchedule, serverSyncPace, validServerSyncPace };
