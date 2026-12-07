"use strict";
const { mkdirSync } = require("node:fs");
const { homedir, networkInterfaces } = require("node:os");
const { join } = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const { UsageError, reportError } = require("./report-output.cjs");
const { runImport } = require("../desktop/importers/host.cjs");
const { createPricer } = require("../desktop/pricing.cjs");
const phone = require("../desktop/phone.cjs");
const query = require("../desktop/query.cjs");

function parseOptions(args) {
  let port = 8765, every = 600000, lan = false;
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (seen.has(flag)) throw new UsageError("Duplicate serve option.");
    seen.add(flag);
    if (flag === "--lan") lan = true;
    else if (flag === "--port") {
      const value = args[++i];
      if (!/^\d+$/.test(value ?? "") || Number(value) > 65535) throw new UsageError("Use a port from 0 to 65535. Port 0 picks an available port.");
      port = Number(value);
    } else if (flag === "--every") {
      const match = /^(\d+)([smh])$/.exec(args[++i] ?? "");
      every = match ? Number(match[1]) * { s: 1000, m: 60000, h: 3600000 }[match[2]] : 0;
      if (every < 1000 || every > 2147483647) throw new UsageError("Invalid import interval. Use a positive duration such as 10m.");
    } else throw new UsageError("Invalid serve arguments.");
  }
  return { port, every, lan };
}

async function serve(args, directory) {
  const { port, every, lan } = parseOptions(args);
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 13) || (major === 23 && minor < 4)) {
    throw new UsageError("Serve needs Node 22.13 or later in the 22.x series, or Node 23.4 or later.");
  }
  const network = lan ? phone.localInterfaces(networkInterfaces())[0] : { address: "127.0.0.1" };
  if (!network) throw new UsageError("No suitable private IPv4 address is available for --lan.");

  const { openLedger } = require("../desktop/ledger.cjs");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const ledger = openLedger(join(directory, "usage.sqlite"));
  const stop = new AbortController();
  let server;
  function interrupt() {
    stop.abort();
    if (server?.listening) {
      server.close();
      server.closeAllConnections();
    }
  }
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    ledger.setPricer(createPricer({ overrides: ledger.prices() }));
    const listening = await phone.start({
      ...network, port, data: () => {
        const db = query.open(directory);
        try { return phone.pageData(db); }
        finally { db.close(); }
      }
    });
    server = listening.server;
    if (stop.signal.aborted) return;
    if (lan) console.error("Warning: LAN access uses unencrypted HTTP. Anyone on this subnet with the link can view your usage.");
    else {
      const bound = server.address().port;
      console.log(`On your laptop, run ssh -L ${bound}:127.0.0.1:${bound} <host>`);
    }
    console.log(listening.url);

    while (!stop.signal.aborted) {
      try {
        const result = await runImport({
          home: homedir(), env: process.env, platform: process.platform, state: ledger.getStates(),
          onBatch: batch => ledger.commitImport(batch),
        });
        for (const source of result.sources) if (source.error) console.error(`Could not read ${source.name} logs.`);
      } catch (error) {
        console.error("Reading logs failed. " + reportError(error).replace(/[\r\n]+/g, " "));
      }
      if (!stop.signal.aborted) {
        try { await wait(every, undefined, { signal: stop.signal }); }
        catch (error) { if (!stop.signal.aborted || error.name !== "AbortError") throw error; }
      }
    }
  } finally {
    interrupt();
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    ledger.close();
  }
}

module.exports = { serve };
