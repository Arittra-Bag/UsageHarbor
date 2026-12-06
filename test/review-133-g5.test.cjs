"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const remote = require("../desktop/remote.cjs");
const query = require("../desktop/query.cjs");
const { openLedger } = require("../desktop/ledger.cjs");
const { formatLimits } = require("../extensions/vscode/limits.cjs");

const tmp = t => { const dir = fs.mkdtempSync(path.join(tmpdir(), "review-133-g5-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test("a connection test fails when the login prints text a sync would read", { skip: process.platform === "win32" }, async t => {
  const dir = tmp(t);
  const ssh = path.join(dir, "ssh-stand-in");
  fs.writeFileSync(ssh, "#!/bin/sh\necho 'Welcome to box'\nexit 0\n", { mode: 0o755 });
  const message = await remote.probe({ host: "me@box", ssh }).then(() => null, error => error.message);
  assert.match(message, /printed text when ssh logged in/);
  const steps = remote.steps(message, { host: "me@box", key: "/keys/id_test", platform: "linux" });
  assert.equal(steps[0].command, "ssh -i /keys/id_test me@box true");
  assert.equal(steps.at(-1).text, "Press Test connection again.");
  // A server that prints nothing still passes.
  fs.writeFileSync(ssh, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await remote.probe({ host: "me@box", ssh });
});

test("limit rows keep a folder-only reading's unknown account, and readers say so", t => {
  const dir = tmp(t);
  const ledger = openLedger(path.join(dir, "usage.sqlite"));
  const now = Date.now();
  const windows = [{ name: "5 hour", usedPercent: 60, windowMinutes: 300, resetsAt: new Date(now + 3600000).toISOString() }];
  const folder = createHash("sha256").update("codex-folder:first").digest("hex").slice(0, 16);
  ledger.setLimit("codex", { at: new Date(now - 60000).toISOString(), origin: "log", seat: folder, account: "first", isDefault: false, windows });
  ledger.setLimit("codex", { at: new Date(now - 60000).toISOString(), origin: "log", seat: "fixture-verified", account: "second", isDefault: false, windows });
  ledger.close();
  const db = query.open(dir);
  let rows;
  try { rows = query.limits(db, { now: new Date(now) }); } finally { db.close(); }
  assert.equal(rows.length, 2);
  const unknown = rows.find(row => row.unverified);
  assert.ok(unknown);
  assert.equal(rows.filter(row => "unverified" in row).length, 1);
  assert.match(formatLimits([unknown], now).text, /60%.*account unknown/);
  assert.doesNotMatch(formatLimits(rows.filter(row => row !== unknown), now).text, /account unknown/);

  // The MCP limits tool keeps the qualifiers without account labels.
  const cli = path.join(__dirname, "../cli/usage-harbor.cjs");
  const request = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });
  const input = [request(1, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } }),
    { jsonrpc: "2.0", method: "notifications/initialized" }, request(2, "tools/call", { name: "limits", arguments: {} })].map(JSON.stringify).join("\n") + "\n";
  const result = spawnSync(process.execPath, [cli, "mcp"], { input, encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, NODE_NO_WARNINGS: "1" } });
  assert.equal(result.status, 0, result.stderr);
  const mcpRows = JSON.parse(JSON.parse(result.stdout.trim().split("\n")[1]).result.content[0].text);
  assert.deepEqual(mcpRows.map(row => [row.kind, row.usedSince, row.unverified]).sort(), [["actual", false, false], ["actual", false, true]]);
  assert.ok(mcpRows.every(row => !("account" in row)));
});

test("an estimate without a percentage is still named an estimate", () => {
  const now = Date.now();
  const estimate = { provider: "claude", account: "Default", window: "5 hour", usedPercent: null, unlimited: false, usedSince: false, kind: "estimate",
    readAt: null, start: new Date(now - 3600000).toISOString(), resetsAt: new Date(now + 3600000).toISOString() };
  const shown = formatLimits([estimate], now);
  assert.equal(shown.text, "Usage: unavailable (estimate)");
  assert.match(shown.tooltip, /estimate/);
  assert.equal(formatLimits([{ ...estimate, kind: "actual" }], now).text, "Usage: unavailable");
});
