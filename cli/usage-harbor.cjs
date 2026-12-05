#!/usr/bin/env node
"use strict";
const { homedir } = require("node:os");
const { join } = require("node:path");
const query = require("../desktop/query.cjs");
const { SOURCES } = require("../desktop/sources.cjs");

function main(args) {
  const commands = { daily: query.daily, monthly: query.monthly, session: query.sessions, limits: query.limits };
  const command = args.shift();
  if (!Object.hasOwn(commands, command)) throw new TypeError("Unknown command.");
  const options = {}, seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (!["--json", "--since", "--until", "--tool"].includes(flag) || seen.has(flag)) throw new TypeError("Invalid arguments.");
    seen.add(flag);
    if (flag === "--json") continue;
    const value = args[++i];
    if (!value || value.startsWith("--")) throw new TypeError("Invalid arguments.");
    const name = flag.slice(2);
    if (name === "tool") {
      if (![...SOURCES.map(source => source.id), "relay"].includes(value)) throw new TypeError("Unknown tool.");
    } else if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new TypeError("Invalid date.");
    options[name] = value;
  }
  if (options.since && options.until && options.since > options.until) throw new TypeError("Invalid date range.");
  const base = process.env.USAGE_HARBOR_DATA || process.env.USAGE_HARBOR_HOME || (process.platform === "darwin" ? join(homedir(), "Library", "Application Support", "Usage Harbor") : process.platform === "win32" ? join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "Usage Harbor") : join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "Usage Harbor"));
  const db = query.open(base);
  try {
    let rows = commands[command](db, options);
    if (command === "limits") rows = rows.filter(row => (!options.tool || ({ claude: "claude-code", codex: "codex", copilot: "copilot" })[row.provider] === options.tool) && (!options.since || localDay(row.readAt ?? row.end) >= options.since) && (!options.until || localDay(row.readAt ?? row.start) <= options.until));
    if (seen.has("--json")) console.log(JSON.stringify(rows));
    else if (rows.length) {
      const keys = Object.keys(rows[0]);
      const cells = [keys, ...rows.map(row => keys.map(key => String(row[key] ?? "")))];
      const widths = keys.map((_, i) => cells.reduce((width, row) => Math.max(width, row[i].length), 0));
      console.log(cells.map(row => row.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd()).join("\n"));
    }
  } finally { db.close(); }
}
function localDay(at) {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
try { main(process.argv.slice(2)); } catch (error) {
  console.error(error.message.replace(/[\r\n]+/g, " "));
  process.exitCode = error instanceof TypeError ? 2 : 1;
}
