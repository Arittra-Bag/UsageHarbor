#!/usr/bin/env node
"use strict";
const { homedir } = require("node:os");
const { join } = require("node:path");
const { writeFileSync } = require("node:fs");
const { weeklyDigest, finalizeWeeklyDigest, weeklyDigestFilename } = require("../desktop/export.cjs");
const query = require("../desktop/query.cjs");
const { SOURCES, LIMIT_SOURCES } = require("../desktop/sources.cjs");
const { money } = require("../desktop/money.cjs");
const { UsageError, openReport, limitDisplayRow, reportError } = require("./report-output.cjs");

function parseOptions(args) {
  const options = {}, seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (!["--json", "--since", "--until", "--tool"].includes(flag) || seen.has(flag)) throw new UsageError("Invalid arguments.");
    seen.add(flag);
    if (flag === "--json") continue;
    const value = args[++i];
    if (!value || value.startsWith("--")) throw new UsageError("Invalid arguments.");
    const name = flag.slice(2);
    if (name === "tool") {
      if (![...SOURCES.map(source => source.id), "relay"].includes(value)) throw new UsageError("Unknown tool.");
    } else if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new UsageError("Invalid date.");
    options[name] = value;
  }
  if (options.since && options.until && options.since > options.until) throw new UsageError("Invalid date range.");
  return { options, seen };
}
function dataDirectory() {
  if (process.env.USAGE_HARBOR_DATA || process.env.USAGE_HARBOR_HOME) return process.env.USAGE_HARBOR_DATA || process.env.USAGE_HARBOR_HOME;
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "Usage Harbor");
  if (process.platform === "win32") return join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "Usage Harbor");
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "Usage Harbor");
}
function usage() {
  return [
    "Usage: usage-harbor <command> [options]",
    "",
    "Commands:",
    "  daily                   Daily token and cost totals",
    "  monthly                 Monthly token and cost totals",
    "  session                 Session totals",
    "  limits                  Latest stored plan limit readings",
    "  digest --week [--html]  Write a weekly digest file (Markdown or HTML)",
    "  mcp                     Run the local MCP server on stdio",
    "  help                    Show this help text",
    "",
    "Options:",
    "  --json                  Print JSON output",
    "  --since YYYY-MM-DD      Include local dates from this date",
    "  --until YYYY-MM-DD      Include local dates through this date",
    "  --tool <id>             Filter by source id",
    "  --week                  Required for digest, write the weekly file",
    "  --html                  With digest --week, write HTML instead of Markdown",
    "  --help, -h              Show this help text",
    "",
    "Environment:",
    "  USAGE_HARBOR_DATA       Override the ledger data folder",
  ].join("\n");
}
function main(args) {
  const { LIMIT_SOURCES } = require("../desktop/sources.cjs");
  if (args[0] === "mcp" && args.length === 1) return require("./mcp.cjs").serve();
  const commands = { daily: query.daily, monthly: query.monthly, session: query.sessions, limits: query.limits };
  const command = args.shift();
  if (!command || command === "--help" || command === "-h" || command === "help") {
    console.log(usage());
    return;
  }
  if (command === "digest") return digest(args);
  if (!Object.hasOwn(commands, command)) throw new UsageError("Unknown command. Run with --help to see usage.");
  const { options, seen } = parseOptions(args);
  const db = openReport(dataDirectory());
  try {
    let rows = commands[command](db, options);
    if (command === "monthly") rows.sort((a, b) => a.month.localeCompare(b.month) || a.tool.localeCompare(b.tool));
    if (command === "limits") rows = rows.filter(row => (!options.tool || LIMIT_SOURCES[row.provider] === options.tool) && (!options.since || localDay(row.readAt ?? row.end) >= options.since) && (!options.until || localDay(row.readAt ?? row.start) <= options.until));
    if (seen.has("--json")) console.log(JSON.stringify(rows));
    else if (rows.length) {
      if (command === "limits") rows = rows.map(limitDisplayRow);
      const columns = new Set();
      for (const row of rows) for (const key of Object.keys(row)) columns.add(key);
      const keys = [...columns];
      const cells = [keys, ...rows.map(row => keys.map(key => {
        const value = key === "cost" && row[key] != null ? money(row[key]) : String(row[key] ?? "");
        return value.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
      }))];
      const widths = keys.map((_, i) => cells.reduce((width, row) => Math.max(width, row[i].length), 0));
      console.log(cells.map(row => row.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd()).join("\n"));
    }
  } finally { db.close(); }
}
function digest(args) {
  if (!args.includes("--week") || args.some(arg => !["--week", "--html"].includes(arg)) || new Set(args).size !== args.length) throw new UsageError("Invalid arguments.");
  const db = openReport(dataDirectory());
  try {
    const html = args.includes("--html");
    const now = new Date();
    const file = weeklyDigestFilename(now, html);
    const contents = finalizeWeeklyDigest(weeklyDigest(db, { now, html }), { html });
    try {
      writeFileSync(file, contents, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if (error.code === "EEXIST") throw new Error("This week's digest is already saved as " + file + ".");
      throw error;
    }
    console.log(`Saved ${file}.`);
  } finally { db.close(); }
}
function localDay(at) {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
if (require.main === module) try { main(process.argv.slice(2)); } catch (error) {
  console.error(reportError(error).replace(/[\r\n]+/g, " "));
  process.exitCode = error instanceof UsageError ? 2 : 1;
}

module.exports = { dataDirectory };
