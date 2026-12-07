"use strict";
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { money } = require("./money.cjs");

class UnknownServer extends Error {
  constructor() { super("Unknown server."); }
}

// Match desktop server validation without loading the SSH runtime into the report package.
function validServerEntry(server) {
  const host = server?.host;
  if (typeof host !== "string" || !host || host.length > 253 ||
      (server.key !== undefined && typeof server.key !== "string")) return false;
  const parts = host.split("@");
  if (parts.length > 2 || !parts.every(part => /^[A-Za-z0-9._:-]+$/.test(part) && !part.startsWith("-")) ||
      /^[^:]*:\d+$/.test(parts.at(-1))) return false;
  const prefix = host.replace(/[^A-Za-z0-9.-]/g, "_").slice(0, 60);
  const hash = createHash("sha256").update(host).digest("hex").slice(0, 8);
  return server.id === `${prefix}-${hash}`;
}

function readReportAccounts(directory) {
  let saved;
  try { saved = JSON.parse(readFileSync(join(directory, "settings.json"), "utf8")); } catch (error) {
    // Match the desktop's defaults when settings are missing or damaged.
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw new Error("Unable to read server settings.");
  }
  const servers = new Map();
  for (const server of Array.isArray(saved?.servers) ? saved.servers : []) {
    if (!validServerEntry(server)) continue;
    const label = server.host;
    // Remote import uses the persisted mirror ID when the typed label exceeds the ledger's account limit.
    const account = label.length > 128 ? server.id : label;
    servers.set(label, { id: server.id, account });
  }
  const remote = new Set([...servers.values()].map(server => server.account));
  const folders = Array.isArray(saved?.extraFolders) ? saved.extraFolders : [];
  // shortcut: old rows follow the new owner when a server or folder label is reused, add a durable row origin in a later release.
  const local = new Set([null, "default", ...folders.map(folder => folder?.label).filter(label => typeof label === "string" && label)]
    .filter(label => !remote.has(label)));
  return { servers, local, known: new Set([...local, ...remote]) };
}

function resolveServer({ servers, local, known }, label) {
  if (label === undefined) return undefined;
  const named = label === "local" ? null : servers.get(label);
  if (named === undefined) throw new UnknownServer();
  return {
    label: named ? label : null,
    id: named?.id,
    selected: named ? new Set([named.account]) : local,
    known,
    excluded: { count: 0, reason: "The account label is missing from the current server and local folder settings." },
  };
}

function serverClause(server, { unknownOnly = false } = {}) {
  if (!server) return { sql: "", values: [] };
  const unknown = "(account IS NOT NULL AND account NOT IN (SELECT value FROM json_each(?)))";
  const known = JSON.stringify([...server.known].filter(account => account !== null));
  if (unknownOnly) return { sql: ` AND ${unknown}`, values: [known] };
  return {
    sql: ` AND ((account IS NULL AND ?) OR account IN (SELECT value FROM json_each(?)) OR ${unknown})`,
    values: [Number(server.selected.has(null)), JSON.stringify([...server.selected].filter(account => account !== null)), known],
  };
}

function countExclusion(excluded, granularity) {
  const field = granularity === "session" ? "sessionSummaries" : "count";
  excluded[field] = (excluded[field] ?? 0) + 1;
}

function includeAccount(server, account, granularity) {
  if (!server || server.selected.has(account)) return true;
  if (!server.known.has(account)) countExclusion(server.excluded, granularity);
  return false;
}

function exclusionLine({ count, sessionSummaries, reason }) {
  const calls = `${count} ${count === 1 ? "call" : "calls"}`;
  const summaries = sessionSummaries ? ` and ${sessionSummaries} ${sessionSummaries === 1 ? "session summary" : "session summaries"}` : "";
  return `Excluded ${calls}${summaries}. ${reason}`;
}

const digestTotals = () => ({ input: 0, cached: 0, output: 0, cost: 0, unpriced: 0 });

function addDigestTotals(total, row, unpriced) {
  for (const field of ["input", "cached", "output", "unpriced"]) {
    const amount = field === "unpriced" ? unpriced : (row[field] ?? 0);
    const value = total[field] + amount;
    if (!Number.isSafeInteger(value)) throw new Error("Digest count exceeds the safe integer range.");
    total[field] = value;
  }
  total.cost += row.cost ?? 0;
  if (!Number.isFinite(total.cost)) throw new Error("Digest cost exceeds the finite range.");
}

function digestServerSplit(accounts, server) {
  const labels = [...(accounts?.servers ?? [])].filter(([label]) => !server || server.label === label);
  if (!labels.length) return;
  const remote = new Map(labels.map(([, { account }]) => [account, new Map()]));
  const local = new Map(), unknown = new Map();

  return {
    addCall(row, key) {
      const rows = remote.get(row.account) ?? (accounts.local.has(row.account) ? local : unknown);
      // Use the same daily subtotals so displayed costs round the same way.
      const total = rows.get(key) ?? digestTotals();
      addDigestTotals(total, row, row.cost === null ? 1 : 0);
      rows.set(key, total);
    },
    format(html) {
      const groups = labels.map(([label, { account }]) => [html ? `<code>${label}</code>` : `\`${label}\``, remote.get(account)]);
      if (local.size) groups.unshift(["Local", local]);
      if (unknown.size) groups.push(["Removed or unknown", unknown]);
      const items = groups.map(([label, rows]) => {
        const total = digestTotals();
        for (const row of rows.values()) addDigestTotals(total, row, row.unpriced);
        const summary = `${total.input} input, ${total.cached} cached and ${total.output} output tokens. ${money(total.cost)} at API rates (USD). ${total.unpriced} unpriced calls.`;
        return html ? `<li>${label} · ${summary}</li>` : `- ${label} · ${summary}`;
      });
      return html ? `<h2>By server</h2><ul>${items.join("")}</ul>` : `\n## By server\n\n${items.join("\n")}\n`;
    },
  };
}

module.exports = { readReportAccounts, resolveServer, serverClause, countExclusion, includeAccount, exclusionLine, digestServerSplit, UnknownServer };
