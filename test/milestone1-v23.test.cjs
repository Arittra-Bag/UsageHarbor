"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const http = require("node:http");
const { spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const vm = require("node:vm");
const { importClaude } = require("../desktop/importers/claude.cjs");
const { importCodex } = require("../desktop/importers/codex.cjs");
const { importKiloCli } = require("../desktop/importers/kilo-cli.cjs");
const { importMux } = require("../desktop/importers/mux.cjs");
const { importCrush } = require("../desktop/importers/crush.cjs");
const statusline = require("../desktop/statusline.cjs");
const { startRelay } = require("../desktop/relay.cjs");
const { openLedger, paretoSummary } = require("../desktop/ledger.cjs");
const { cacheWaste } = require("../desktop/planner.cjs");
const { formatMarkdownSummary, formatJsonSummary } = require("../desktop/export.cjs");
const { deviceHash, writeDeviceSnapshot, readPeerSnapshots } = require("../desktop/sync.cjs");
const { page, APP } = require("./page.cjs");

function tempDir(t, prefix = "uh-m1-") {
  const dir = fs.mkdtempSync(join(tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeJsonl(file, lines) {
  fs.mkdirSync(join(file, ".."), { recursive: true });
  fs.writeFileSync(file, lines.map(l => JSON.stringify(l) + "\n").join(""));
}

// Audit #9: unreadable subfolder skips only that folder and marks partialError so pruneStates is skipped.
test("Audit #9: an unreadable subfolder does not drop sibling files or clear saved states", {
  skip: (process.platform === "win32" || process.getuid?.() === 0) && "requires POSIX chmod enforcement",
}, async t => {
  const home = tempDir(t, "uh-audit9-");
  const good = join(home, ".claude", "projects", "good", "s1.jsonl");
  const lockedDir = join(home, ".claude", "projects", "locked");
  const lockedFile = join(lockedDir, "s2.jsonl");
  const line = id => ({
    type: "assistant", timestamp: "2026-12-01T10:00:00.000Z", sessionId: "s1", cwd: "/work/app",
    message: { id, model: "claude-sonnet-5", role: "assistant", content: [],
      usage: { input_tokens: 100, output_tokens: 10 } },
  });
  writeJsonl(good, [line("msg_good_1")]);
  writeJsonl(lockedFile, [line("msg_locked_1")]);
  fs.chmodSync(lockedDir, 0o000);
  try {
    const rows = [];
    const summary = await importClaude({
      home, env: {}, state: {}, onProgress() {},
      commit: ({ rows: batch }) => rows.push(...batch),
    });
    assert.equal(summary.found, true);
    assert.equal(rows.map(r => r.extId).join(","), "msg_good_1");
    assert.ok(summary.error, "partial read error must mark summary.error so pruneStates skips");
  } finally {
    fs.chmodSync(lockedDir, 0o755);
  }
});

// Audit #10: Codex fork/subagent files keep their own session, cwd and provider when parent session_meta replays.
test("Audit #10: Codex forked file keeps its own session id when parent session_meta replays", async t => {
  const home = tempDir(t, "uh-audit10-");
  const file = join(home, ".codex", "sessions", "2026", "12", "01", "rollout-fork.jsonl");
  writeJsonl(file, [
    { timestamp: "2026-12-01T10:00:00.000Z", type: "session_meta",
      payload: { id: "child-session", cwd: "/work/child", model_provider: "openai", originator: "codex_cli_rs", source: { subagent: "research" } } },
    { timestamp: "2026-12-01T10:00:01.000Z", type: "session_meta",
      payload: { id: "parent-session", cwd: "/work/parent", model_provider: "anthropic", originator: "codex_cli_rs", source: "cli" } },
    { timestamp: "2026-12-01T10:00:02.000Z", type: "turn_context", payload: { model: "gpt-6.2-sol", cwd: "/work/child" } },
    { timestamp: "2026-12-01T10:00:03.000Z", type: "token_usage_record",
      payload: { response_id: "resp_child_1", usage: { input_tokens: 500, cached_input_tokens: 0, output_tokens: 20 } } },
  ]);
  const rows = [];
  await importCodex({ home, env: {}, state: {}, copied: {}, onProgress() {}, commit: ({ rows: batch }) => rows.push(...batch) });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].session, "child-session");
  assert.equal(rows[0].project, "child");
  assert.equal(rows[0].provider, "openai");
  assert.equal(rows[0].agent, "subagent");
});

// Audit #12: Kilo CLI fork skip, Mux AI SDK 5 + 7 handling, Crush same-second cost growth.
test("Audit #12: Kilo CLI skips fork-copied messages older than their session", async t => {
  const home = tempDir(t, "uh-kilo-fork-");
  const dir = join(home, ".local", "share", "kilo");
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "kilo.db"));
  db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, time_created INTEGER NOT NULL);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);`);
  db.prepare("INSERT INTO session VALUES (?, ?)").run("ses_parent", 1796000000000);
  db.prepare("INSERT INTO session VALUES (?, ?)").run("ses_fork", 1796000050000);
  const blob = created => JSON.stringify({
    role: "assistant", providerID: "anthropic", modelID: "claude-sonnet-5", cost: 0.1,
    path: { cwd: "/work/kilo" }, time: { created, completed: created + 1000 },
    tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
  });
  db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run("m_orig", "ses_parent", 1796000010000, 1796000011000, blob(1796000010000));
  db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run("m_copy", "ses_fork", 1796000010000, 1796000051000, blob(1796000010000));
  db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run("m_new", "ses_fork", 1796000060000, 1796000061000, blob(1796000060000));
  db.close();

  const rows = [];
  await importKiloCli({ home, env: {}, state: {}, onProgress() {}, commit: ({ rows: batch }) => rows.push(...batch) });
  assert.deepEqual(rows.map(r => r.extId), ["kilo-cli:m_orig", "kilo-cli:m_new"]);
});

test("Audit #12: Mux supports AI SDK 5 fresh-only Anthropic counts and AI SDK 7 nested inputTokenDetails", async t => {
  const home = tempDir(t, "uh-mux-sdk-");
  const chat = join(home, ".xum", "sessions", "ws-sdk", "chat.jsonl");
  writeJsonl(chat, [
    // AI SDK 5 Anthropic: inputTokens is fresh-only (100 < 600 + 300), no inputTokenDetails.
    { id: "m-v5", role: "assistant", metadata: {
      model: "anthropic:claude-sonnet-5", timestamp: 1796000010000,
      usage: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 600 },
      providerMetadata: { anthropic: { cacheCreationInputTokens: 300 } },
    } },
    // AI SDK 7 nested details: inputTokens already total, cacheWriteTokens and cacheCreation1hInputTokens.
    { id: "m-v7", role: "assistant", metadata: {
      model: "anthropic:claude-opus-5", timestamp: 1796000020000,
      usage: { inputTokens: 1500, outputTokens: 50,
        inputTokenDetails: { noCacheTokens: 100, cacheReadTokens: 1000, cacheWriteTokens: 400 },
        outputTokenDetails: { textTokens: 40, reasoningTokens: 10 } },
      providerMetadata: { anthropic: { cacheCreation1hInputTokens: 250 } },
    } },
  ]);
  const rows = [];
  await importMux({ home, env: {}, state: {}, onProgress() {}, commit: ({ rows: batch }) => rows.push(...batch) });
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].input, rows[0].cached, rows[0].cacheWrite], [1000, 600, 300]);
  assert.deepEqual([rows[1].input, rows[1].cached, rows[1].cacheWrite, rows[1].cacheWrite1h, rows[1].reasoning], [1500, 1000, 400, 250, 10]);
});

test("Audit #12: Crush imports cost growth occurring in the same whole-second updated_at", async t => {
  const home = tempDir(t, "uh-crush-sec-");
  const dir = join(home, "work", "proj");
  fs.mkdirSync(join(dir, ".crush"), { recursive: true });
  const registry = join(home, ".local", "share", "crush", "projects.json");
  fs.mkdirSync(join(registry, ".."), { recursive: true });
  fs.writeFileSync(registry, JSON.stringify({ projects: [{ path: dir, data_dir: ".crush" }] }));
  const dbPath = join(dir, ".crush", "crush.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_session_id TEXT, title TEXT, message_count INTEGER, prompt_tokens INTEGER, completion_tokens INTEGER, cost REAL, updated_at INTEGER, created_at INTEGER);
    CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, parts TEXT, model TEXT, created_at INTEGER, updated_at INTEGER);`);
  db.prepare("INSERT INTO sessions VALUES (?, NULL, 's', 1, 100, 10, 0.25, 1796000100, 1796000000)").run("ses-1");
  db.prepare("INSERT INTO messages VALUES ('m1', 'ses-1', 'assistant', '[]', 'claude-sonnet-5', 1796000001, 1796000001)").run();
  db.close();

  const state = {};
  const rows = [];
  await importCrush({ home, env: {}, platform: "darwin", state, onProgress() {},
    commit({ rows: batch, states }) { rows.push(...batch); Object.assign(state, states); } });
  assert.equal(rows.length, 1);

  const writer = new DatabaseSync(dbPath);
  writer.prepare("UPDATE sessions SET cost = 0.60 WHERE id = 'ses-1'").run(); // same updated_at!
  writer.close();
  const rows2 = [];
  await importCrush({ home, env: {}, platform: "darwin", state, onProgress() {},
    commit({ rows: batch, states }) { rows2.push(...batch); Object.assign(state, states); } });
  assert.equal(rows2.length, 1);
  assert.ok(Math.abs(rows2[0].knownCost - 0.35) < 1e-6);
});

// Audit #13: Symlinked settings.json Undo from another Claude folder restores original statusLine.
test("Audit #13: statusline uninstall from a second symlinked folder restores the original status line", t => {
  const root = tempDir(t, "uh-status-link-");
  const sharedDir = join(root, "dotfiles");
  const dirA = join(root, "claude-a");
  const dirB = join(root, "claude-b");
  const dataDir = join(root, "data");
  fs.mkdirSync(sharedDir, { recursive: true });
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  const target = join(sharedDir, "settings.json");
  const original = JSON.stringify({ statusLine: { type: "command", command: "echo custom" } }, null, 2) + "\n";
  fs.writeFileSync(target, original);
  fs.symlinkSync(target, join(dirA, "settings.json"));
  fs.symlinkSync(target, join(dirB, "settings.json"));

  const inst = statusline.install({ claudeDir: dirA, dataDir, platform: "darwin" });
  assert.equal(inst.installed, true);
  assert.equal(statusline.status({ claudeDir: dirB, dataDir }).installed, true);

  const undone = statusline.uninstall({ claudeDir: dirB, dataDir });
  assert.equal(undone.installed, false);
  assert.equal(fs.readFileSync(target, "utf8"), original);
  assert.equal(fs.existsSync(join(dirA, "settings.json.usage-harbor-backup")), false);
});

// Audit #14: 2 MB request to a capped relay returns 429 JSON cleanly without ECONNRESET.
test("Audit #14: relay 429 handles a 2 MB request body without resetting the connection", async t => {
  const relay = await startRelay({
    port: 0,
    allow: () => "Daily limit reached",
    onRecord() {},
  });
  t.after(() => new Promise(resolve => { relay.closeAllConnections(); relay.close(resolve); }));
  const large = JSON.stringify({ model: "gpt-6.2-sol", input: "x".repeat(2 * 1024 * 1024) });
  const res = await new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1", port: relay.address().port, path: "/v1/responses", method: "POST", agent: false,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(large), authorization: "Bearer sk-test" },
    }, response => {
      const chunks = [];
      response.on("data", c => chunks.push(c));
      response.on("end", () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(large);
  });
  assert.equal(res.status, 429);
  assert.equal(JSON.parse(res.body).error.code, "usage_harbor_budget");
});

// Audit #15: Linux install.sh stops when usage-harbor process is running.
test("Audit #15: install.sh refuses to install on Linux while Usage Harbor is running", {
  skip: process.platform === "win32" && "POSIX shell test",
}, t => {
  const box = tempDir(t, "uh-linux-guard-");
  for (const d of ["bin", "release", "tmp", "home"]) fs.mkdirSync(join(box, d));
  const sh = join(__dirname, "..", "site", "install.sh");
  const deb = "UsageHarbor-9.8.7-Ubuntu-amd64.deb";
  const payload = "deb-bytes";
  const hash = require("node:crypto").createHash("sha256").update(payload).digest("hex");
  fs.writeFileSync(join(box, "release", deb), payload);
  fs.writeFileSync(join(box, "release", "SHA256SUMS.txt"), `${hash}  ${deb}\n`);
  const real = tool => ["/usr/bin", "/bin", "/sbin"].map(d => join(d, tool)).find(f => fs.existsSync(f));
  const fakes = {
    curl: 'while [ $# -gt 1 ]; do [ "$1" != -o ] || out="$2"; shift; done\ncp "$RELEASE/${1##*/}" "$out"',
    mktemp: `[ $# -gt 1 ] || set -- -d "$TMPDIR/tmp.XXXXXX"\nexec ${real("mktemp")} "$@"`,
    pgrep: '[ "$1" = -x ] && [ "$2" = usage-harbor ] && exit 0\nexit 1',
    "apt-get": 'echo ran > "$HOME/apt-ran"',
    sudo: 'echo ran > "$HOME/sudo-ran"',
  };
  for (const [name, body] of Object.entries(fakes)) {
    fs.writeFileSync(join(box, "bin", name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  for (const tool of ["awk", "cat", "chmod", "cp", "head", "id", "mkdir", "mv", "rm", "rmdir", "sed", "sha256sum", "shasum"]) {
    if (real(tool) && !fs.existsSync(join(box, "bin", tool))) fs.symlinkSync(real(tool), join(box, "bin", tool));
  }
  const result = spawnSync("/bin/sh", [sh], {
    encoding: "utf8",
    env: { PATH: join(box, "bin"), HOME: join(box, "home"), TMPDIR: join(box, "tmp"), RELEASE: join(box, "release"),
      UH_VERSION: "9.8.7", UH_OS: "Linux", UH_ARCH: "x86_64" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage Harbor is running/);
  assert.equal(fs.existsSync(join(box, "home", "apt-ran")), false);
});

// Audit #16: render() preserves keyboard focus on [data-key] elements when lists rebuild.
test("Audit #16: render restores focus to the control matching activeElement.dataset.key", () => {
  const stub = page();
  let focusedKey = null;
  let sourceToggle = null;
  stub.document.querySelector = selector => {
    if (selector === '[data-key="source:claude-code"]' && sourceToggle) {
      return { focus: () => { focusedKey = "source:claude-code"; } };
    }
    return null;
  };
  const sourcesNode = stub.get("sources");
  const origReplace = sourcesNode.replaceChildren.bind(sourcesNode);
  sourcesNode.replaceChildren = (...items) => {
    // Simulate detachment of the previously focused switch so activeElement drops to body before render() ends.
    stub.document.activeElement = stub.document.body;
    origReplace(...items);
    for (const item of items) {
      for (const child of item.children || []) {
        if (child?.children?.[0]?.dataset?.key === "source:claude-code") sourceToggle = child.children[0];
      }
    }
  };
  vm.runInNewContext(APP, stub.window, { filename: "app.js" });
  stub.window.app.state = {
    firstRun: false, range: 30, totals: {}, tools: [], models: [], projects: [], sessions: [],
    calendar: [], rhythm: [], insights: {}, plans: {}, limits: {}, limitHistory: {}, windowUse: {},
    budgets: [], prices: { overrides: [], unpriced: [] },
    sources: [{ id: "claude-code", name: "Claude Code", found: true, files: 1, rows: 1, roots: ["/tmp/c"] }],
    settings: { sources: { "claude-code": true }, theme: "system", alertThresholds: [80, 95] },
  };
  stub.document.activeElement = { dataset: { key: "source:claude-code" } };
  stub.window.app.render();
  assert.equal(focusedKey, "source:claude-code");
});

// Audit #17: DST transition at 00:00 (America/Santiago 2026-09-06) keeps Today hourly buckets non-empty.
test("Audit #17: Today hourly buckets are non-empty when DST jumps forward at local midnight", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "uh-dst-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  ledger.setPricer(() => ({ cost: 1, saved: 0 }));
  // 2026-09-06 00:00 in America/Santiago jumps to 01:00 (-03:00). 12:30 local is 15:30Z.
  ledger.insert([{ source: "claude-code", extId: "dst-1", at: "2026-09-06T15:30:00.000Z", provider: "anthropic",
    model: "claude-sonnet-5", client: "Claude Code", endpoint: "claude-code", status: 200, input: 1000, cached: 0, output: 10 }]);
  const rep = ledger.report({ now: new Date("2026-09-06T16:00:00.000Z"), days: 1, timeZone: "America/Santiago" });
  assert.ok(rep.series.buckets.length >= 23, `expected >= 23 hourly buckets, got ${rep.series.buckets.length}`);
  assert.equal(rep.series.buckets.reduce((s, b) => s + b.total, 0), 1);
});

// Audit #18: Cache waste uses costOf so long-prompt pricing tiers apply.
test("Audit #18: cacheWaste prices cold restarts at the model's long-prompt tier", () => {
  const NOW = Date.parse("2026-12-02T12:00:00.000Z");
  const MINUTE = 60000;
  const tieredPrices = {
    "claude-sonnet-5": {
      provider: "anthropic", input: 3, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6, output: 15,
      tiers: [{ above: 200000, input: 6, cacheRead: 0.6, cacheWrite: 7.5, cacheWrite1h: 12, output: 22.5 }],
    },
  };
  const calls = [0, 10, 20, 30].map((m, i) => ({
    source: "claude-code", model: "claude-sonnet-5", project: "big-ctx", session: "s1", agent: null,
    input: 300000, cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: 100, cost: 1.8,
    at: new Date(NOW - 3600000 + m * MINUTE).toISOString(),
  }));
  const card = cacheWaste({ calls, project: "big-ctx", prices: tieredPrices, now: NOW });
  assert.ok(card);
  // 3 breaks * 300k tokens * (6.0 - 0.6)/1M = 3 * 1.62 = $4.86 (base tier would be $2.43).
  assert.match(card.lines[0], /\$4\.86/);
});

// Pareto summary & Gini bounds.
test("paretoSummary computes 80/20 counts, shares, and Gini concentration", () => {
  const equal = paretoSummary([{ name: "a", cost: 10 }, { name: "b", cost: 10 }, { name: "c", cost: 10 }, { name: "d", cost: 10 }]);
  assert.equal(equal.topCount, 4);
  assert.equal(equal.totalCount, 4);
  assert.equal(equal.gini, 0);

  const skewed = paretoSummary([{ name: "big", cost: 85 }, { name: "mid", cost: 10 }, { name: "tiny1", cost: 3 }, { name: "tiny2", cost: 2 }]);
  assert.equal(skewed.topCount, 1);
  assert.equal(skewed.totalCount, 4);
  assert.ok(Math.abs(skewed.topShare - 0.85) < 1e-9);
  assert.deepEqual(skewed.topNames, ["big"]);
  assert.ok(skewed.gini > 0.5 && skewed.gini < 1);

  assert.deepEqual(paretoSummary([]), { topCount: 0, totalCount: 0, topShare: 0, topNames: [], gini: 0 });
});

// Active sessions, sessionDetail, and per-account planAccounts.
test("ledger reports activeSessions, sessionDetail, and per-account planAccounts", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "uh-ledger-v23-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  ledger.setPricer(() => ({ cost: 2.5, saved: 0.5 }));
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  const workSeat = ledger.upsertSeat({ seat: "org-work-1", source: "claude", account: "work", label: "Work", orgName: "Acme", seatTier: "team" });
  ledger.insert([
    { source: "claude-code", extId: "c1", at: new Date(now - 5 * 60000).toISOString(), provider: "anthropic", model: "claude-opus-5-5",
      client: "Claude Code", project: "harbor", branch: "staging", session: "ses-live", endpoint: "claude-code", status: 200,
      input: 10000, cached: 5000, cacheWrite: 1000, output: 500, agent: "main", seat: workSeat, account: "work", via: "cli" },
    { source: "claude-code", extId: "c2", at: new Date(now - 3 * 60000).toISOString(), provider: "anthropic", model: "claude-haiku-5-5",
      client: "Claude Code", project: "harbor", branch: "staging", session: "ses-live", endpoint: "claude-code", status: 200,
      input: 2000, cached: 0, output: 100, agent: "subagent", seat: workSeat, account: "work", via: "cli" },
    { source: "claude-code", extId: "c3", at: new Date(now - 60 * 60000).toISOString(), provider: "anthropic", model: "claude-sonnet-5-5",
      client: "Claude Code", project: "old", branch: "main", session: "ses-old", endpoint: "claude-code", status: 200,
      input: 1000, cached: 0, output: 100, agent: "main" },
  ]);
  ledger.setPlan(`anthropic:${workSeat}`, 100);
  const rep = ledger.report({ now: new Date(now), days: 30, timeZone: "UTC" });
  assert.equal(rep.activeSessions.length, 1);
  assert.equal(rep.activeSessions[0].session, "ses-live");
  assert.equal(rep.activeSessions[0].calls, 2);
  assert.ok(rep.insights.pareto.projects.totalCount >= 1);

  const detail = ledger.sessionDetail("ses-live", "claude-code");
  assert.equal(detail.calls, 2);
  assert.equal(detail.cost, 5);
  assert.equal(detail.mainCost, 2.5);
  assert.equal(detail.subagentCost, 2.5);
  assert.equal(detail.models.length, 2);
  assert.equal(detail.recentCalls.length, 2);

  const workPlan = rep.planAccounts.find(p => p.seat === workSeat);
  assert.ok(workPlan);
  assert.equal(workPlan.monthly, 100);
  assert.equal(workPlan.value, 5);
  assert.equal(workPlan.orgName, "Acme");
});

// export.cjs strips PII, emails, org names, paths, and session ids.
test("export.cjs generates Markdown and JSON summaries without leaking PII", () => {
  const sample = {
    range: 30,
    totals: { cost: 42.5, calls: 120, input: 1000000, cached: 750000, output: 50000, saved: 12.3 },
    insights: {
      cacheRate: 0.75,
      cacheSaved: 12.3,
      pareto: {
        projects: { topCount: 2, totalCount: 5, topShare: 0.84, topNames: ["/Users/secret/private-client"], gini: 0.62 },
        models: { topCount: 1, totalCount: 3, topShare: 0.82, topNames: ["claude-sonnet-5-5"], gini: 0.55 },
      },
    },
    tools: [{ id: "claude-code", name: "Claude Code", cost: 35, calls: 100 }],
    models: [{ name: "claude-sonnet-5-5", cost: 35, share: 0.82, vital: true }],
    limits: {
      claude: { kind: "actual", name: "5 hour", usedPercent: 64, email: "alice@secret.corp", orgName: "SecretOrg",
        windows: [{ name: "5 hour", usedPercent: 64 }] },
    },
  };
  const md = formatMarkdownSummary(sample);
  const json = formatJsonSummary(sample);
  for (const out of [md, json]) {
    assert.ok(!out.includes("alice@secret.corp"));
    assert.ok(!out.includes("SecretOrg"));
    assert.ok(!out.includes("private-client"));
    assert.ok(!out.includes("/Users/secret"));
    assert.ok(out.includes("claude-sonnet-5-5"));
  }
  assert.equal(JSON.parse(json).totals.cost, 42.5);

  const withUnpriced = {
    range: 30,
    totals: { cost: 30, calls: 12, unpriced: 2, input: 1000, cached: 0, output: 100 },
    insights: {
      pareto: {
        models: { topCount: 3, totalCount: 3, topShare: 1, topNames: ["m1", "m2", "m3"], gini: 0.2 },
      },
    },
    tools: [{ id: "claude-code", name: "Claude Code", cost: 30, calls: 12 }],
    models: [
      { name: "m1", cost: 15, unpriced: 0, share: 0.5, vital: true },
      { name: "m2", cost: 10, unpriced: 0, share: 0.33, vital: true },
      { name: "m3", cost: 5, unpriced: 0, share: 0.17, vital: true },
      { name: "mystery-model", cost: 0, unpriced: 2, share: 0, vital: false },
    ],
  };
  const unpricedMd = formatMarkdownSummary(withUnpriced);
  const unpricedJson = JSON.parse(formatJsonSummary(withUnpriced));
  assert.match(unpricedMd, /\(2 unpriced\)/);
  assert.match(unpricedMd, /3 of 4 models account for 100% of spend/);
  assert.match(unpricedMd, /\| mystery-model \| - \| No price \|/);
  assert.doesNotMatch(unpricedMd, /mystery-model.*\$0\.00/);
  assert.equal(unpricedJson.totals.unpriced, 2);
  assert.equal(unpricedJson.pareto.models.totalCount, 4);
  assert.equal(unpricedJson.models.find(m => m.name === "mystery-model").unpriced, 2);
});

// sync.cjs writes atomic snapshot and ignores symlinks / oversized peer files.
test("sync.cjs writes atomic device snapshot and aggregates valid peer snapshots safely", t => {
  const syncDir = tempDir(t, "uh-sync-");
  const ownId = "device-uuid-alpha";
  const ownHash = deviceHash(ownId);
  const res = writeDeviceSnapshot(syncDir, {
    deviceId: ownId, label: "MacBook Pro",
    report30d: { totals: { cost: 50, calls: 200, input: 1000, cached: 500, output: 100 }, tools: [{ id: "codex", name: "Codex", cost: 50, calls: 200 }], series: { buckets: [] } },
  });
  assert.equal(res.hash, ownHash);

  const peerHash = deviceHash("device-uuid-beta");
  writeDeviceSnapshot(syncDir, {
    deviceId: "device-uuid-beta", label: "Linux Box",
    report30d: { totals: { cost: 30, calls: 90, input: 500, cached: 100, output: 50 }, tools: [{ id: "claude-code", name: "Claude Code", cost: 30, calls: 90 }], series: { buckets: [] } },
  });

  // Malformed file, symlink, and oversized file must all be skipped safely.
  const badHash = deviceHash("device-bad");
  fs.writeFileSync(join(syncDir, `usage-harbor-${badHash}.json`), "{broken");
  const symHash = deviceHash("device-sym");
  fs.symlinkSync(join(syncDir, `usage-harbor-${peerHash}.json`), join(syncDir, `usage-harbor-${symHash}.json`));
  // Valid JSON and a matching hash, so only the size limit keeps it out.
  const bigHash = deviceHash("device-big");
  fs.writeFileSync(join(syncDir, `usage-harbor-${bigHash}.json`), JSON.stringify({ version: 1, deviceHash: bigHash, label: "Big",
    updatedAt: new Date().toISOString(), totals: { cost: 1 }, padding: "x".repeat(2 * 1024 * 1024) }));

  const peers = readPeerSnapshots(syncDir, ownHash);
  assert.equal(peers.peerCount, 1);
  assert.equal(peers.peers[0].label, "Linux Box");
  assert.equal(peers.combined30dCost, 30);
});
