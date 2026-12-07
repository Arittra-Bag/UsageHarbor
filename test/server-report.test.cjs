"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { weeklyDigest, weeklyDigestFilename } = require("../desktop/export.cjs");
const { openLedger } = require("../desktop/ledger.cjs");
const { runImport } = require("../desktop/importers/host.cjs");
const { checkHost, extraRoots, hostId, labelOf } = require("../desktop/remote.cjs");
const { SOURCES } = require("../desktop/sources.cjs");
const { readReportAccounts } = require("../desktop/server-report.cjs");
const { saveWeeklyDigest } = require("../desktop/weekly-digest.cjs");
const { settingsSaver } = require("./weekly-digest-test-support.cjs");

const cli = join(__dirname, "../cli/usage-harbor.cjs");
const label = "build_box";
const longLabel = "a".repeat(140);
const detached = "removed-label";
const folderLabel = "personal's";
const model = "Qwen/Qwen2-1.5B-Instruct";
const hosts = [label, longLabel].map(host => ({ host, id: hostId(host), key: "/private/example-key", lastAt: "private-sync-time" }));
const longAccount = labelOf(hosts[1]);

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-server-report-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ servers: hosts, extraFolders: [{ label: folderLabel, path: "/private/example-folder" }] }));
  const now = new Date(), lastWeek = new Date(now);
  lastWeek.setUTCDate(lastWeek.getUTCDate() - 7);
  const ledger = openLedger(join(dir, "usage.sqlite"));
  for (const at of [now, lastWeek]) {
    ledger.insert([
      { session: "default", input: 1, knownCost: 1 },
      { session: "extra", account: folderLabel, input: 2, knownCost: 2 },
      { session: "remote", account: label, input: 4, knownCost: 4 },
      { session: "remote-long", account: longAccount, input: 8, knownCost: 8 },
      { session: "old-server", account: detached, input: 16, knownCost: 16 },
      { session: "literal-default", account: "default", input: 32, knownCost: 32 },
    ].map(row => ({ source: "codex", at: at.toISOString(), model, output: 1, ...row })));
  }
  for (const [seat, account, usedPercent] of [["first", null, 10], ["extra", folderLabel, 20], ["detached", detached, 40]]) {
    ledger.upsertSeat({ source: "codex", seat, account, label: "private-seat-" + seat });
    ledger.setLimit("codex", { at: now.toISOString(), seat, isDefault: account === null,
      windows: [{ name: "5 hour", usedPercent, resetsAt: new Date(now.getTime() + 3600000).toISOString() }] });
  }
  ledger.commitImport({ limits: { codex: [{
    server: hosts[1].id, at: now.toISOString(),
    primary: { used_percent: 30, window_minutes: 300, resets_at: Math.floor((+now + 3600000) / 1000) },
  }] } });
  ledger.close();
  const env = { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, XDG_CONFIG_HOME: dir, USAGE_HARBOR_DATA: dir, TZ: "UTC" };
  return { dir, run: (args, input) => spawnSync(process.execPath, [cli, ...args], { cwd: dir, env, input, encoding: "utf8" }) };
}

function cliRows(run, ...args) {
  const result = run([...args, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.doesNotMatch(result.stdout, /private-sync-time|example-key|example-folder/);
  if (args.includes("--server")) assert.ok(!result.stdout.includes(detached));
  const payload = JSON.parse(result.stdout);
  return payload.rows ?? payload;
}

test("CLI filters reports by exact server label or this computer", t => {
  const { run } = fixture(t);
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(cliRows(run, "daily", "--since", today, "--server", label, "--tool", "codex")[0].input, 4);
  assert.equal(cliRows(run, "daily", "--since", today, "--server", "local")[0].input, 35);
  assert.equal(cliRows(run, "daily", "--since", today)[0].input, 63);
  assert.equal(cliRows(run, "monthly", "--since", today, "--server", longLabel)[0].tokens, 9);
  assert.deepEqual(cliRows(run, "session", "--server", label).map(row => row.session), ["remote"]);
  assert.deepEqual(cliRows(run, "limits", "--server", longLabel).map(row => [row.account, row.usedPercent]), [[longLabel, 30]]);
  assert.deepEqual(cliRows(run, "limits", "--server", "local").map(row => row.usedPercent).sort(), [10, 20]);

  for (const unknown of [detached, folderLabel, "BUILD_BOX", longAccount, "example' OR 1=1"]) {
    const result = run(["daily", "--server", unknown]);
    assert.deepEqual([result.status, result.stdout, result.stderr], [2, "", "Unknown server.\n"]);
  }
});

test("MCP filters all four tools and only advertises the optional string", t => {
  const { dir, run } = fixture(t);
  const ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.insert([{ at: new Date().toISOString(), source: "codex", account: detached, granularity: "session", model, input: 64, output: 1 }]);
  ledger.close();
  const request = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });
  const call = (id, name, args) => request(id, "tools/call", { name, arguments: args });
  const today = new Date().toISOString().slice(0, 10), range = { since: today, until: today };
  const messages = [
    request(1, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test" } }),
    { jsonrpc: "2.0", method: "notifications/initialized" },
    request(2, "tools/list", {}),
    call(3, "limits", { server: longLabel }),
    call(4, "usage_today", { server: label }),
    call(5, "usage_range", { ...range, server: "local" }),
    call(6, "top_models", { ...range, server: longLabel }),
    call(7, "usage_today", { server: folderLabel }),
    call(8, "usage_today", { server: false }),
    call(9, "usage_today", {}),
  ];
  const result = run(["mcp"], messages.map(message => JSON.stringify(message)).join("\n") + "\n");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  for (const secret of [label, longLabel, longAccount, detached, "private-seat", "personal", "/private/"]) assert.ok(!result.stdout.includes(secret), secret);
  const [, list, limits, todayUsage, rangeUsage, models, unknown, invalid, all] = result.stdout.trim().split("\n").map(JSON.parse);
  for (const tool of list.result.tools) {
    assert.equal(tool.inputSchema.properties.server.type, "string");
    assert.ok(!tool.inputSchema.required?.includes("server"));
  }
  const payload = response => JSON.parse(response.result.content[0].text);
  assert.equal(payload(limits).rows[0].usedPercent, 30);
  assert.deepEqual([todayUsage, rangeUsage, models, all].map(response => payload(response).rows[0].input), [4, 35, 8, 127]);
  assert.equal(payload(limits).excluded.count, 2);
  for (const report of [todayUsage, rangeUsage, models]) assert.equal(payload(report).excluded.count, 1);
  for (const report of [limits, todayUsage, rangeUsage, models]) assert.equal(payload(report).excluded.sessionSummaries, 1);
  assert.equal(payload(all).excluded, undefined);
  assert.deepEqual(unknown.error, { code: -32602, message: "Unknown server." });
  assert.equal(invalid.error.code, -32602);
});

test("weekly digest groups configured labels in Markdown and HTML and honors the filter", t => {
  const { dir, run } = fixture(t);
  const markdown = weeklyDigestFilename(), html = weeklyDigestFilename(new Date(), true);
  const result = run(["digest", "--week"]);
  assert.equal(result.status, 0, result.stderr);
  const text = readFileSync(join(dir, markdown), "utf8");
  assert.match(text, /Input tokens: 63\n/);
  assert.match(text, /\n## By server\n/);
  assert.match(text, /Local · 35 input/);
  assert.match(text, /Removed or unknown · 16 input/);
  assert.ok(text.includes(label));
  assert.ok(text.includes(longLabel));
  assert.doesNotMatch(text, /personal|private|removed-label/);
  assert.ok(!text.includes(longAccount));
  const htmlResult = run(["digest", "--week", "--server", longLabel, "--html"]);
  assert.equal(htmlResult.status, 0, htmlResult.stderr);
  const selected = readFileSync(join(dir, html), "utf8");
  assert.match(selected, /Input tokens: 8<\/li>/);
  assert.match(selected, /<h2>By server<\/h2>/);
  assert.ok(selected.includes(longLabel));
  for (const secret of [longAccount, label, "personal", "/private/"]) assert.ok(!selected.includes(secret), secret);
  rmSync(join(dir, markdown));
  const local = run(["digest", "--server", "local", "--week"]);
  assert.equal(local.status, 0, local.stderr);
  assert.match(readFileSync(join(dir, markdown), "utf8"), /Input tokens: 35\n/);
  assert.match(local.stdout, /Excluded 1 call\./);
  assert.match(readFileSync(join(dir, markdown), "utf8"), /Excluded 1 call\./);
  assert.doesNotMatch(readFileSync(join(dir, markdown), "utf8"), /By server/);

  rmSync(join(dir, markdown));
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ servers: [], extraFolders: [{ label: folderLabel }] }));
  const detachedDigest = run(["digest", "--week"]);
  assert.equal(detachedDigest.status, 0, detachedDigest.stderr);
  const grouped = readFileSync(join(dir, markdown), "utf8");
  assert.match(grouped, /Input tokens: 63\n/);
  assert.doesNotMatch(grouped, /By server|Removed or unknown/);
  assert.ok(!grouped.includes(label));
  assert.ok(!grouped.includes(longLabel));
});

test("weekly server totals share the report read and keep precise, checked subtotals", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-digest-subtotal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ servers: [hosts[0]] }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.insert([
    { source: "codex", account: label, at: "2026-12-03T10:30:00Z", input: Number.MAX_SAFE_INTEGER - 4, cached: 3, knownCost: 0.0012 },
    { source: "codex", account: label, at: "2026-12-04T10:30:00Z", input: 4, output: 2 },
  ]);
  ledger.close();
  const db = require("../desktop/query.cjs").open(dir);
  try {
    let reads = 0;
    const counted = { prepare(sql) { reads++; return db.prepare(sql); } };
    const text = weeklyDigest(counted, { now: new Date("2026-12-09T12:00:00Z"), accounts: readReportAccounts(dir) });
    assert.equal(reads, 1);
    assert.match(text, /Input tokens: 9007199254740991\n/);
    assert.match(text, /build_box` · 9007199254740991 input, 3 cached and 2 output tokens\. \$0\.0012 at API rates \(USD\)\. 1 unpriced calls\./);
  } finally { db.close(); }
});

test("desktop manual and automatic digests use the same configured labels", async t => {
  let cleanup = () => {};
  t.after(() => cleanup());
  const { dir } = fixture(t);
  const folder = join(dir, "automatic");
  mkdirSync(folder);
  assert.equal(saveWeeklyDigest(dir, { digestAuto: true, digestFolder: folder }), true);
  const saved = readFileSync(join(folder, weeklyDigestFilename()), "utf8");
  assert.match(saved, /\n## By server\n/);
  assert.ok(saved.includes(label));
  assert.ok(saved.includes(longLabel));
  assert.ok(!saved.includes(longAccount));

  const home = join(dir, "home");
  mkdirSync(home);
  const call = await settingsSaver(dir, home, fn => { cleanup = fn; }, { settings: { servers: hosts, serverSyncEvery: "manual" } });
  const file = join(dir, "manual.html");
  assert.equal(await call({ canceled: false, filePath: file }), file);
  const html = readFileSync(file, "utf8");
  assert.match(html, /<h2>By server<\/h2>/);
  assert.ok(html.includes(label));
  assert.ok(html.includes(longLabel));
  assert.doesNotMatch(html, /private|personal/);
  assert.ok(!html.includes(longAccount));
});

test("filters count only in-scope exclusions, including zero", t => {
  const { dir, run } = fixture(t);
  const today = new Date().toISOString().slice(0, 10);
  const now = new Date(), lastWeek = new Date(now);
  lastWeek.setUTCDate(lastWeek.getUTCDate() - 7);
  const ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.insert([
    { at: now.toISOString(), source: "gemini", account: detached, input: 64, output: 1 },
    { at: now.toISOString(), source: "codex", account: detached, granularity: "session", input: 128, output: 1 },
  ]);
  const resetsAt = new Date(now.getTime() + 3600000).toISOString();
  ledger.setLimit("codex", { at: now.toISOString(), seat: "detached", isDefault: false,
    windows: [{ name: "5 hour", usedPercent: 40, resetsAt }, { name: "weekly", usedPercent: 50, resetsAt }] });
  ledger.close();
  assert.equal(cliRows(run, "limits").filter(row => row.account === "private-seat-detached").length, 2);
  const cases = [
    [["daily", "--since", today, "--tool", "codex"], 1, 1],
    [["daily", "--since", today], 2, 1],
    [["daily", "--since", "2099-01-01"], 0],
    [["limits", "--since", today, "--tool", "codex"], 1, 1],
    [["limits", "--since", today, "--tool", "gemini"], 1],
    [["limits", "--until", lastWeek.toISOString().slice(0, 10)], 1],
    [["limits", "--since", "2099-01-01"], 0],
  ];
  for (const [args, count, sessionSummaries] of cases) {
    for (const scope of [label, "local"]) {
      const result = run([...args, "--server", scope, "--json"]);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout).excluded, {
        count, reason: "The account label is missing from the current server and local folder settings.",
        ...(sessionSummaries ? { sessionSummaries } : {}),
      });
      const text = run([...args, "--server", scope]);
      assert.equal(text.status, 0, text.stderr);
      const notes = text.stdout.split("\n").filter(line => line.startsWith("Excluded "));
      assert.deepEqual(notes, [`Excluded ${count} ${count === 1 ? "call" : "calls"}${sessionSummaries ? " and 1 session summary" : ""}. The account label is missing from the current server and local folder settings.`]);
    }
  }
});

test("removal puts a saved label in the unknown bucket until a local folder reuses it", t => {
  const { dir, run } = fixture(t);
  const today = new Date().toISOString().slice(0, 10);
  const settings = join(dir, "settings.json");
  const extraFolders = [{ label: folderLabel }];
  writeFileSync(settings, JSON.stringify({ servers: [hosts[1]], extraFolders }));
  const local = () => JSON.parse(run(["daily", "--since", today, "--server", "local", "--json"]).stdout);
  assert.equal(local().rows[0].input, 35);
  assert.equal(local().excluded.count, 2);
  writeFileSync(settings, JSON.stringify({ servers: [hosts[1]], extraFolders: [...extraFolders, { label }] }));
  assert.equal(local().rows[0].input, 39);
  assert.equal(local().excluded.count, 1);
  writeFileSync(settings, JSON.stringify({ servers: hosts, extraFolders }));
  assert.equal(local().rows[0].input, 35);
  assert.equal(cliRows(run, "daily", "--since", today, "--server", label)[0].input, 4);
});

test("report settings accept the same valid server entries as desktop settings", t => {
  const { dir, run } = fixture(t);
  const candidates = [
    ...hosts,
    ...["user@::1", "bad:2222", "-option", "too@many@parts", "path/name", "invalid<host>"].map(host => ({ host, id: hostId(host) })),
    { host: "different-id", id: hostId("other") },
    { host: "invalid-key", id: hostId("invalid-key"), key: [] },
    null,
  ];
  const accepted = candidates.filter(server => {
    try { return server.id === hostId(checkHost(server.host)) && (server.key === undefined || typeof server.key === "string"); } catch { return false; }
  });
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ servers: candidates }));
  assert.deepEqual(readReportAccounts(dir).servers, new Map(accepted.map(server => [server.host, { id: server.id, account: labelOf(server) }])));
  const result = run(["daily", "--server", "different-id"]);
  assert.deepEqual([result.status, result.stdout, result.stderr], [2, "", "Unknown server.\n"]);
});

test("named limits read canonical mirrored Codex quotas and keep the exact labels", async t => {
  const { dir, run } = fixture(t);
  const defaultServer = { host: "default", id: hostId("default") };
  const servers = [defaultServer, ...hosts];
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ servers, extraFolders: [{ label: folderLabel }] }));
  const mirror = join(dir, "mirror");
  const now = new Date(), reset = Math.floor((+now + 3600000) / 1000);
  for (const [server, usedPercent] of [[defaultServer, 60], [hosts[1], 75]]) {
    const sessions = join(mirror, server.id, ".codex", "sessions");
    mkdirSync(sessions, { recursive: true });
    const lines = [
      { type: "session_meta", payload: { id: "fixture-quota-rollout-" + usedPercent, creator_account_id: "private-quota-seat" } },
      { timestamp: now.toISOString(), type: "event_msg", payload: { type: "token_count",
        rate_limits: { primary: { used_percent: usedPercent, window_minutes: 300, resets_at: reset } },
        info: { total_token_usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
      } },
    ];
    writeFileSync(join(sessions, "fixture.jsonl"), lines.map(line => JSON.stringify(line)).join("\n") + "\n");
  }
  const ledgerFile = join(dir, "usage.sqlite"), settingsFile = join(dir, "settings.json");
  const ledger = openLedger(ledgerFile);
  try {
    ledger.upsertSeat({ seat: "first", source: "codex", label: "default" });
    await runImport({ home: join(dir, "empty-home"), env: {}, platform: process.platform,
      enabled: Object.fromEntries(SOURCES.filter(tool => tool.id !== "codex").map(tool => [tool.id, false])),
      extraRoots: servers.flatMap(server => extraRoots(mirror, [server]).map(root => ({ ...root, server: server.id }))),
      onBatch: batch => ledger.commitImport(batch),
    });
    assert.deepEqual(ledger.serverLimits(servers.map(server => ({ id: server.id, label: server.host }))).codex
      .map(reading => [reading.label, reading.windows[0].usedPercent]), [["default", 60], [longLabel, 75]]);
  } finally { ledger.close(); }

  const original = readFileSync(ledgerFile), settings = readFileSync(settingsFile);
  const named = run(["limits", "--server", "default"]);
  assert.equal(named.status, 0, named.stderr);
  assert.match(named.stdout, /^codex {2,}default {2,}/m);
  assert.doesNotMatch(named.stdout, /private-quota-seat/);
  assert.ok(!named.stdout.includes(defaultServer.id));
  for (const [expected, cutoff] of [
    [[["default", 60]], ["--tool", "codex", "--since", now.toISOString().slice(0, 10)]],
    [[], ["--tool", "gemini"]],
    [[], ["--since", "2099-01-01"]],
  ]) {
    const rows = cliRows(run, "limits", "--server", "default", ...cutoff);
    assert.deepEqual(rows.map(row => [row.account, row.usedPercent]), expected);
  }
  assert.deepEqual(cliRows(run, "limits", "--server", longLabel).map(row => [row.account, row.usedPercent]), [[longLabel, 75]]);
  assert.deepEqual(cliRows(run, "limits", "--server", label), []);
  for (const [flags, percents] of [[[], [10, 20, 40]], [["--server", "local"], [10, 20]]]) {
    const existing = run(["limits", ...flags]);
    assert.equal(existing.status, 0, existing.stderr);
    assert.match(existing.stdout, /^codex {2,}Default {2,}/m);
    assert.deepEqual(cliRows(run, "limits", ...flags).map(row => row.usedPercent).sort(), percents);
  }
  assert.deepEqual(readFileSync(ledgerFile), original);
  assert.deepEqual(readFileSync(settingsFile), settings);
});
