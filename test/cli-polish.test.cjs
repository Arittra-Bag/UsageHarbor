"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const { weeklyDigestFilename } = require("../desktop/export.cjs");
const { openLedger } = require("../desktop/ledger.cjs");
const { pageData } = require("../desktop/phone.cjs");
const query = require("../desktop/query.cjs");

const root = join(__dirname, "..");
const cli = join(root, "cli/usage-harbor.cjs");
const ledgerFile = dir => join(dir, "usage.sqlite");
const request = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });
const initialize = request(1, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });
const initialized = { jsonrpc: "2.0", method: "notifications/initialized" };
const toolsList = request(2, "tools/list", {});
const usageRange = request(3, "tools/call", { name: "usage_range", arguments: { since: "2026-01-01", until: "2026-01-31" } });

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-cli-polish-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function run(dir, args, { messages = [], preload } = {}) {
  return spawnSync(process.execPath, [...(preload ? ["--require", preload] : []), cli, ...args], {
    cwd: dir, encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, TZ: "UTC" },
    input: messages.map(message => JSON.stringify(message) + "\n").join(""),
  });
}

test("CLI and MCP hide only the SQLite warning when opening a report", t => {
  const dir = scratch(t);
  openLedger(ledgerFile(dir)).close();
  const preload = join(dir, "warnings.cjs");
  writeFileSync(preload, `const Module = require("node:module");
    const load = Module._load;
    Module._load = function (name, ...args) {
      if (name === "node:sqlite") process.emitWarning("Another experimental feature", "ExperimentalWarning");
      return load.call(this, name, ...args);
    };`);
  for (const args of [["daily", "--json"], ["mcp"]]) {
    const result = run(dir, args, { preload, messages: [initialize, initialized, usageRange] });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /ExperimentalWarning: Another experimental feature/);
    assert.doesNotMatch(result.stderr, /SQLite is an experimental feature/);
    assert.ok(result.stdout.trim().split("\n").every(line => JSON.parse(line)));
  }
  if (process.versions.node.startsWith("22.")) {
    const direct = spawnSync(process.execPath, ["-e", "require('./desktop/query.cjs').open(process.argv[1]).close()", dir], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH } });
    assert.equal(direct.status, 0, direct.stderr);
    assert.match(direct.stderr, /ExperimentalWarning: SQLite is an experimental feature/);
  }
});

test("CLI and MCP see committed WAL data while the desktop writer stays open", t => {
  const dir = scratch(t);
  const file = ledgerFile(dir);
  const writer = openLedger(file);
  try {
    const snapshot = readFileSync(file);
    writer.insert([{ source: "codex", at: "2026-01-01T12:00:00Z", model: "fixture", input: 42 }]);
    assert.deepEqual(readFileSync(file), snapshot);
    const wal = readFileSync(file + "-wal");
    assert.ok(wal.length > 0);
    const daily = run(dir, ["daily", "--json"]);
    assert.equal(daily.status, 0, daily.stderr);
    assert.equal(JSON.parse(daily.stdout)[0].input, 42);
    const mcp = run(dir, ["mcp"], { messages: [initialize, initialized, usageRange] });
    assert.equal(mcp.status, 0, mcp.stderr);
    const response = JSON.parse(mcp.stdout.trim().split("\n")[1]);
    assert.equal(JSON.parse(response.result.content[0].text).rows[0].input, 42);
    assert.deepEqual(readFileSync(file), snapshot);
    assert.deepEqual(readFileSync(file + "-wal"), wal);
  } finally {
    writer.close();
  }
});

test("CLI translates damaged SQLite ledgers and extended disk I/O errors", t => {
  const dir = scratch(t);
  writeFileSync(ledgerFile(dir), "not a database");
  const bad = run(dir, ["daily"]);
  assert.equal(bad.status, 1);
  assert.equal(bad.stderr, "The ledger is damaged.\n");

  const preload = join(dir, "io-error.cjs");
  writeFileSync(preload, `require(${JSON.stringify(join(root, "desktop/query.cjs"))}).open = () => {
    throw Object.assign(new Error("disk I/O error"), { code: "ERR_SQLITE_ERROR", errcode: 266 });
  };`);
  const io = run(dir, ["limits"], { preload });
  assert.equal(io.status, 1);
  assert.equal(io.stderr, "The ledger is damaged.\n");
});

test("CLI names the existing weekly digest without overwriting it", t => {
  const dir = scratch(t);
  openLedger(ledgerFile(dir)).close();
  const now = "2026-12-08T12:00:00.000Z";
  const preload = join(dir, "clock.cjs");
  writeFileSync(preload, `global.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [${JSON.stringify(now)}])); }
  };`);
  for (const html of [false, true]) {
    const file = weeklyDigestFilename(new Date(now), html);
    writeFileSync(join(dir, file), "existing digest");
    const result = run(dir, ["digest", "--week", ...(html ? ["--html"] : [])], { preload });
    assert.equal(result.status, 1);
    assert.equal(result.stderr, "This week's digest is already saved as " + file + ".\n");
    assert.equal(readFileSync(join(dir, file), "utf8"), "existing digest");
  }
});

test("CLI keeps limits JSON fields and prints a short human-readable table", t => {
  const dir = scratch(t);
  const ledger = openLedger(ledgerFile(dir));
  const now = new Date();
  const resetsAt = new Date(now.getTime() + 3600000).toISOString();
  ledger.upsertSeat({ seat: "codex-default", source: "codex", label: "default" });
  ledger.setLimit("codex", { at: now.toISOString(), seat: "codex-default", windows: [{ name: "5 hour", windowMinutes: 300, usedPercent: 90, resetsAt }] });
  ledger.setLimit("copilot", { at: now.toISOString(), windows: [{ name: "premium requests", used: 10, entitlement: 50, unlimited: true, resetsAt }] });
  ledger.close();

  const plain = run(dir, ["limits"]);
  assert.equal(plain.status, 0, plain.stderr);
  const [heading, ...rows] = plain.stdout.trimEnd().split("\n");
  assert.deepEqual(heading.split(/ {2,}/), ["Provider", "Account", "Window", "Used", "Resets (UTC)"]);
  assert.ok(rows.some(row => /^codex +Default +5 hour +90% /.test(row)));
  assert.ok(rows.some(row => /^copilot +Default +premium requests +10 \(unlimited\) /.test(row)));
  const json = run(dir, ["limits", "--json", "--tool", "codex"]);
  assert.equal(json.status, 0, json.stderr);
  const records = JSON.parse(json.stdout);
  assert.equal(records.length, 1);
  assert.deepEqual(Object.keys(records[0]), ["provider", "account", "window", "usedPercent", "resetsAt", "source", "readAt", "kind", "start", "end", "cost", "calls", "usedSince", "used", "entitlement", "unlimited", "ageMs", "runOutAt"]);
  assert.equal(records[0].account, "default");
});

test("CLI monthly sorts by month and tool while Phone view keeps its order", t => {
  const dir = scratch(t);
  const ledger = openLedger(ledgerFile(dir));
  ledger.insert([
    { source: "codex", at: "2026-01-01T12:00:00Z", input: 1 },
    { source: "claude-code", at: "2026-01-02T12:00:00Z", input: 2 },
    { source: "codex", at: "2026-02-01T12:00:00Z", input: 3 },
  ]);
  ledger.close();

  const json = run(dir, ["monthly", "--json"]);
  assert.equal(json.status, 0, json.stderr);
  const expected = [["2026-01", "claude-code"], ["2026-01", "codex"], ["2026-02", "codex"]];
  assert.deepEqual(JSON.parse(json.stdout).map(({ month, tool }) => [month, tool]), expected);
  const plain = run(dir, ["monthly"]);
  assert.equal(plain.status, 0, plain.stderr);
  assert.deepEqual(plain.stdout.trimEnd().split("\n").slice(1).map(row => row.split(/ {2,}/).slice(0, 2)), expected);

  const db = query.open(dir);
  try {
    const phone = pageData(db, new Date(2026, 0, 15, 12));
    assert.deepEqual(phone.monthly.map(({ tool }) => tool), ["Codex", "Claude Code"]);
  } finally { db.close(); }
});

test("CLI usage errors exit 2 and internal TypeErrors exit 1", t => {
  const dir = scratch(t);
  for (const args of [["unknown"], ["daily", "--tool"], ["daily", "--until", "2026-02-30"], ["digest", "--html"]]) {
    assert.equal(run(dir, args).status, 2);
  }
  const preload = join(dir, "type-error.cjs");
  writeFileSync(preload, `require(${JSON.stringify(join(root, "desktop/query.cjs"))}).open = () => {
    throw new TypeError("Internal report failure.");
  };`);
  const result = run(dir, ["daily"], { preload });
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "Internal report failure.\n");
});

test("MCP lists tools once the client completes initialization", t => {
  const dir = scratch(t);
  const result = run(dir, ["mcp"], { messages: [initialize, toolsList, initialized, { ...toolsList, id: 4 }] });
  assert.equal(result.status, 0, result.stderr);
  const [initial, early, ready] = result.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(initial.result.protocolVersion, "2025-11-25");
  assert.equal(early.error.code, -32002);
  assert.deepEqual(ready.result.tools.map(tool => tool.name), ["limits", "usage_today", "usage_range", "top_models"]);
});

test("offline npm pack includes the README and the report module", t => {
  const dir = scratch(t);
  const manifest = "packaging/npm/package.json";
  const pkg = JSON.parse(readFileSync(join(root, manifest)));
  for (const file of [manifest, "packaging/npm/README.md", "packaging/npm/prepare.cjs", ...pkg.files]) {
    mkdirSync(join(dir, dirname(file)), { recursive: true });
    copyFileSync(join(root, file), join(dir, file));
  }
  const packageDir = join(dir, "packaging/npm");
  const pack = spawnSync("npm", ["pack", "--offline", "--json"], {
    cwd: packageDir, encoding: "utf8", shell: process.platform === "win32",
    env: { ...process.env, npm_config_cache: join(dir, "npm-cache") },
  });
  assert.equal(pack.status, 0, pack.error ?? pack.stderr);
  const [result] = JSON.parse(pack.stdout);
  assert.ok(result.files.some(file => file.path === "README.md"));
  assert.ok(result.files.some(file => file.path === "cli/report-output.cjs"));
  const help = spawnSync(process.execPath, [join(packageDir, "cli/usage-harbor.cjs"), "help"], { encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Usage: usage-harbor/);
});
