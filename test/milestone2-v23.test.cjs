"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const { page, APP } = require("./page.cjs");

const html = readFileSync(join(__dirname, "..", "desktop", "index.html"), "utf8").replace(/\r\n/g, "\n");
const css = readFileSync(join(__dirname, "..", "desktop", "app.css"), "utf8").replace(/\r\n/g, "\n");
const js = readFileSync(join(__dirname, "..", "desktop", "app.js"), "utf8").replace(/\r\n/g, "\n");

const load = (extra = {}) => {
  const stub = page();
  Object.assign(stub.harbor, extra);
  const wrap = node => {
    node.attrs ??= {};
    node.childNodes = node.children;
    node.setAttribute = (k, v) => { node.attrs[k] = String(v); };
    node.getAttribute = k => node.attrs[k] ?? null;
    node.querySelector = sel => {
      const cls = sel.startsWith(".") ? sel.slice(1) : null;
      const walk = cur => {
        if (cls && String(cur?.className ?? "").split(/\s+/).includes(cls)) return cur;
        for (const ch of cur?.children ?? []) {
          if (typeof ch === "object") { const hit = walk(ch); if (hit) return hit; }
        }
        return null;
      };
      return walk(node);
    };
    return node;
  };
  const origGet = stub.document.getElementById;
  const origCreate = stub.document.createElement;
  stub.document.getElementById = id => wrap(origGet(id));
  stub.document.createElement = tag => wrap(origCreate(tag));
  vm.runInNewContext(
    APP + "\n;globalThis.app.showProject = showProject; globalThis.app.showSession = showSession; globalThis.app.renderWindowUse = renderWindowUse; globalThis.app.renderSuggestions = renderSuggestions; globalThis.app.setSuggested = v => { suggested = v; };",
    stub.window,
    { filename: "app.js" },
  );
  return { ...stub, get: stub.document.getElementById, app: stub.window.app };
};

const tick = () => new Promise(resolve => setTimeout(resolve, 10));

const baseState = overrides => ({
  firstRun: false,
  range: 30,
  updatedAt: new Date().toISOString(),
  totals: { cost: 12.5, previousCost: 10, calls: 20, input: 10000, cached: 5000, output: 1000, saved: 2, unpriced: 0 },
  sources: [{ id: "claude-code", name: "Claude Code", found: true, files: 1, rows: 5 }],
  accounts: [
    { id: "claude-default", kind: "claude", label: "default", isDefault: true, found: true, seats: [{ seat: "s1", orgName: "Personal", seatTier: "max" }] },
  ],
  plans: { anthropic: { monthly: 100, value: 120 }, openai: { monthly: null, value: 0 } },
  planAccounts: [],
  activeSessions: [],
  limits: {},
  limitHistory: {},
  windowUse: {},
  series: { unit: "day", buckets: [] },
  tools: [],
  models: [],
  projects: [],
  sessions: [],
  calendar: [],
  rhythm: [],
  insights: { pareto: {} },
  relay: { running: true, port: 8766, baseUrls: { openai: "http://127.0.0.1:8766/v1", anthropic: "http://127.0.0.1:8766/anthropic" }, recent: [] },
  budgets: [],
  prices: { overrides: [], unpriced: [], models: 100 },
  settings: { sources: { "claude-code": true }, theme: "system", trayTitle: true, trayTitleMode: "cost", checkUpdates: true },
  ...overrides,
});

test("ambient background flow exists in HTML and CSS without tripping reduced motion", () => {
  assert.match(html, /<div class="ambient-flow" aria-hidden="true"><\/div>/);
  assert.match(css, /\.ambient-flow::before/);
  assert.match(css, /@keyframes harbor-flow-a/);
  assert.match(css, /prefers-reduced-motion: reduce[\s\S]*animation: none !important/);
});

test("planLabel humanizes Pro Lite and homeTitle skips Default folder prefix when org and tier exist", () => {
  const cut = (from, to) => js.slice(js.indexOf(from), js.indexOf(to, js.indexOf(from)));
  const code = [
    cut("const capital", "\n// Short age"),
    cut("const seatHome", "\nfunction seatRow"),
  ].join("\n");
  const state = {
    accounts: [
      { id: "c-def", kind: "claude", label: "default", isDefault: true, seats: [{ seat: "s1", orgName: "Personal", seatTier: "max" }] },
      { id: "g-def", kind: "gemini", label: "default", isDefault: true, seats: [] },
    ],
  };
  const out = vm.runInNewContext(`${code}\nJSON.stringify([
    planLabel("codex", { plan: "prolite" }),
    homeTitle(state.accounts[0]),
    homeTitle(state.accounts[1])
  ])`, { state });
  assert.deepEqual(JSON.parse(out), ["Pro Lite plan", "Personal · Max", "Default folder"]);
});

test("plan limits label Live, Snapshot, and Estimated cleanly without repeated per-window disclaimers", () => {
  const { app, get } = load();
  const now = new Date();
  app.state = baseState({
    limits: {
      claude: {
        kind: "actual", origin: "claude-app", usedSince: true, at: new Date(now - 300000).toISOString(),
        windows: [
          { name: "5 hour", usedPercent: 10, windowMinutes: 300, resetsAt: new Date(now.getTime() + 3600000).toISOString() },
          { name: "weekly", usedPercent: 86, windowMinutes: 10080, resetsAt: new Date(now.getTime() + 86400000).toISOString() },
        ],
      },
      codex: {
        kind: "actual", origin: "log", usedSince: false, plan: "prolite", at: now.toISOString(),
        windows: [{ name: "weekly", usedPercent: 13, windowMinutes: 10080, resetsAt: new Date(now.getTime() + 86400000).toISOString() }],
      },
    },
  });
  app.render();

  const textOf = node => (typeof node === "string" ? node : [node.textContent || "", ...(node.children ?? []).map(textOf)].join(" ")).trim();
  const firstTag = get("limit-list").children[0].children[0].children[0];
  assert.match(firstTag.children[0].className, /\bswatch\b/);
  assert.match(firstTag.children[1].className, /\blogo\b/);
  const limitText = textOf(get("limit-list"));
  assert.match(limitText, /\bSnapshot\b/);
  assert.match(limitText, /\bLive\b/);
  assert.match(limitText, /\bPro Lite plan\b/);
  const matches = limitText.match(/Snapshot reading/g) ?? [];
  assert.equal(matches.length, 1, "Snapshot note appears once per limit reading, not repeated per window bar");
});

test("active sessions strip and Pareto project driver copy render when present", async () => {
  let detailCalls = [];
  const { app, get } = load({
    sessionDetail: async (id, source) => {
      detailCalls.push([id, source]);
      return {
        session: id, source, cost: 4.5, mainCost: 3.0, subagentCost: 1.5, calls: 6, input: 1000, cached: 500, output: 200,
        models: [{ model: "claude-sonnet-5-5", calls: 6, cost: 4.5, input: 1000, cached: 500, output: 200 }],
        recentCalls: [{ at: new Date().toISOString(), model: "claude-sonnet-5-5", input: 1000, output: 200, cost: 4.5 }],
      };
    },
  });
  app.state = baseState({
    activeSessions: [{
      session: "sess-1", source: "claude-code", tool: "Claude Code", project: "easydash", model: "claude-sonnet-5-5",
      calls: 4, cost: 2.34, lastAt: new Date().toISOString(),
    }],
    projects: [{ name: "easydash", sessions: 2, cost: 8.0 }, { name: "docs", sessions: 1, cost: 2.0 }],
    insights: { pareto: { projects: { topCount: 1, totalCount: 2, topShare: 0.8, gini: 0.5 } } },
  });
  app.render();

  assert.equal(get("active-sessions").hidden, false);
  assert.equal(get("active-list").children.length, 1);
  assert.match(get("projects-note").textContent, /1 of 2 projects drive 80% of spend · Gini 0\.50/);

  get("active-list").children[0].listeners.click[0]();
  await tick();
  assert.deepEqual(detailCalls, [["sess-1", "claude-code"]]);
  assert.ok(get("sheet-body").children.length >= 2, "Drill-down appends breakdown sections under summary facts");
});

test("Budgets collapses unused relay setup cleanly, collapses uncustomized per-account rows behind toggle, and drives Plan value", async () => {
  const planCalls = [];
  const { app, get } = load({
    setPlan: async (key, value) => { planCalls.push([key, value]); },
  });
  app.state = baseState({
    planAccounts: [
      { key: "anthropic:default", provider: "anthropic", label: "default", orgName: "Personal", seatTier: "max", monthly: null, value: 180 },
      { key: "anthropic:1234567890abcdef", provider: "anthropic", label: "work", orgName: "Acme", seatTier: "team_standard", monthly: null, value: 45 },
    ],
  });
  app.render();

  assert.equal(get("relay-details").hidden, true, "Unused relay setup collapses by default");
  assert.equal(get("relay-details-toggle").getAttribute("aria-expanded"), "false");
  get("relay-details-toggle").listeners.click[0]();
  assert.equal(get("relay-details").hidden, false);

  assert.equal(get("plan-accounts").hidden, true, "Per-account pricing collapses when no overrides are saved");
  assert.equal(get("plan-accounts-toggle").hidden, false);
  get("plan-accounts-toggle").listeners.click[0]();
  assert.equal(get("plan-accounts").hidden, false);
  assert.equal(get("plan-accounts").children.length, 3);
  const secondRowForm = get("plan-accounts").children[2].children[1];
  const secondInput = secondRowForm.children[0].children[0];
  secondInput.value = "40";
  secondRowForm.listeners.submit[0]({ preventDefault() {} });
  await tick();
  assert.deepEqual(planCalls, [["anthropic:1234567890abcdef", 40]]);

  // Custom per-account prices drive Overview's Plan value ratio directly.
  app.state = baseState({
    plans: { anthropic: { monthly: null, value: 300 }, openai: { monthly: null, value: 0 } },
    planAccounts: [
      { key: "anthropic:default", provider: "anthropic", label: "default", orgName: "Personal", seatTier: "max", monthly: 100, value: 200 },
      { key: "anthropic:1234567890abcdef", provider: "anthropic", label: "work", orgName: "Acme", seatTier: "team_standard", monthly: 50, value: 100 },
    ],
  });
  app.render();
  assert.equal(get("plan-ratio").textContent, "2.0×");
});

test("Settings wires check-updates-now, export-summary modal, and local sync folder", async () => {
  const calls = [];
  const { app, get } = load({
    checkUpdatesNow: async () => { calls.push("checkUpdatesNow"); return { checked: true, update: null, upToDate: true }; },
    exportSummary: async (format, span, save) => {
      calls.push(["exportSummary", format, span, save]);
      return { text: "# Usage Harbor Summary\n\n- Total: $12.50", filePath: save ? "/tmp/summary.md" : null };
    },
    setSyncFolder: async val => { calls.push(["setSyncFolder", val]); return { syncFolder: "/tmp/sync-box" }; },
    syncFolderNow: async () => { calls.push("syncFolderNow"); return { peerCount: 1, combined30dCost: 50 }; },
  });
  app.state = baseState({
    settings: { sources: { "claude-code": true }, theme: "system", trayTitle: true, trayTitleMode: "both", syncFolder: "/tmp/sync-box" },
    sync: { peerCount: 1, combined30dCost: 42.5, error: null },
  });
  app.render();

  assert.equal(get("sync-now").hidden, false);
  assert.match(get("sync-peers-note").textContent, /1 peer device · \$42\.50 combined 30-day spend/);

  get("check-updates-now").listeners.click[0]({ currentTarget: get("check-updates-now") });
  await tick();
  assert.equal(get("status").textContent, "You are running the latest version.");

  get("export-summary-btn").listeners.click[0]();
  await tick();
  assert.match(get("export-preview").textContent, /^# Usage Harbor Summary/);

  get("export-save-json").listeners.click[0]({ currentTarget: get("export-save-json") });
  await tick();

  get("sync-now").listeners.click[0]({ currentTarget: get("sync-now") });
  await tick();
  get("sync-clear").listeners.click[0]({ currentTarget: get("sync-clear") });
  await tick();

  assert.deepEqual(calls, [
    "checkUpdatesNow",
    ["exportSummary", "markdown", 30, false],
    ["exportSummary", "json", 30, true],
    "syncFolderNow",
    ["setSyncFolder", null],
  ]);
});

test("Overview layout puts KPI cards first, Switch Step 1 copy button in step-head, and filters redundant note", () => {
  assert.ok(html.indexOf('aria-label="Summary"') < html.indexOf('id="limits"'), "KPI cards lead Overview above Plan limits");
  assert.ok(html.indexOf('id="switch"') < html.indexOf('id="window-use"'), "What used this window follows Switch card");
  const step1 = html.slice(html.indexOf('<div class="switch-step">'), html.indexOf('</div>', html.indexOf('id="switch-copy"')) + 6);
  assert.match(step1, /class="step-head"[\s\S]*id="switch-copy"/, "Step 1 copy button sits inside .step-head on the right");
  assert.match(js, /text\("switch-copy",\s*to \? `Copy to \$\{folder\(to\)\}` : "Copy session"\)/);
});

test("autoPick falls back to 30-day project or tool model when 7-day project has no calls for picked tool", () => {
  const { autoPick } = require("../desktop/planner.cjs");
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  const minute = 60000;
  const hour = 3600000;
  const day = 86400000;
  const calls = [];
  const readings = [];
  // Two-hour blocks on days 1..4 in another project for codex headroom calibration,
  // while target project "harbor" only had codex calls 12 days ago (outside 7d window, inside 30d).
  for (const ago of [1, 2, 3, 4]) {
    const start = now - ago * day;
    for (let i = 0; i < 8; i++) {
      calls.push({ source: "codex", at: new Date(start + 5 * minute + i * 15 * minute).toISOString(), project: "other", model: "gpt-6.2-sol", cost: 1 });
    }
    const reset = new Date(start + 10 * day).toISOString();
    readings.push(
      { source: "codex", name: "weekly", at: new Date(start).toISOString(), usedPercent: 10, resetsAt: reset },
      { source: "codex", name: "weekly", at: new Date(start + 2 * hour).toISOString(), usedPercent: 14, resetsAt: reset },
    );
  }
  calls.push({ source: "codex", at: new Date(now - 12 * day).toISOString(), project: "harbor", model: "gpt-6.1-mini", cost: 5 });
  readings.push({ source: "codex", name: "weekly", at: new Date(now - 5 * minute).toISOString(), usedPercent: 20, resetsAt: new Date(now + 4 * day).toISOString() });
  const pick = autoPick({ calls, readings, project: "harbor", now, timeZone: "UTC", locale: "en-US", prices: {} });
  assert.equal(pick.lines[0], "Codex with gpt-6.1-mini.");
});

test("ledger.report().windowUse includes copilot and recent non-plan tools while keeping codex null without limits", t => {
  const fs = require("node:fs");
  const { tmpdir } = require("node:os");
  const { openLedger } = require("../desktop/ledger.cjs");
  const folder = fs.mkdtempSync(join(tmpdir(), "uh-win-all-"));
  const ledger = openLedger(join(folder, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(folder, { recursive: true, force: true }); });
  ledger.setPricer(r => ({ cost: (r.input + (r.output ?? 0)) / 1e6, saved: null }));
  const now = new Date("2026-12-04T12:00:00.000Z");
  ledger.setLimit("copilot", {
    at: now.toISOString(),
    windows: [{ name: "premium requests", usedPercent: 25, resetsAt: "2027-01-01T00:00:00.000Z" }],
  });
  ledger.insert([
    { source: "copilot", extId: "c1", at: "2026-12-04T11:30:00.000Z", provider: "github", model: "claude-sonnet-5.5", client: "Copilot CLI", endpoint: "copilot", status: 200, session: "s-cp", project: "web", input: 1_000_000, cached: 0, output: 0 },
    { source: "gemini", extId: "g1", at: "2026-12-04T11:45:00.000Z", provider: "google", model: "gemini-3-pro", client: "Gemini CLI", endpoint: "gemini", status: 200, session: "s-gm", project: "cli", input: 2_000_000, cached: 0, output: 0 },
  ]);
  const report = ledger.report({ now, days: 1, timeZone: "UTC" });
  assert.equal(report.windowUse.codex, null);
  assert.equal(report.windowUse.copilot.cost, 1);
  assert.equal(report.windowUse.gemini.cost, 2);
  assert.equal(report.windowUse.gemini.byModel[0].name, "gemini-3-pro");
});

test("renderWindowUse renders dynamic tool tabs and showProject populates observed Model mix fallback", async () => {
  const { app, get } = load({
    projectPlan: async () => ({
      cards: [{ id: "headroom", title: "Plan headroom", lines: ["Codex has room."], tone: "ok" }],
      pick: { id: "pick", title: "Suggested", lines: ["Codex with gpt-6.2-sol."], tone: "ok" },
      models: [
        { model: "claude-opus-5-5", source: "claude-code", calls: 12, cost: 14.2, unpriced: 0, share: 1 },
        { model: "mystery-model", source: "claude-code", calls: 2, cost: 0, unpriced: 2, share: 0 },
      ],
      subagentSummary: { mainCost: 10, subagentCost: 4.2 },
    }),
  });
  const now = new Date();
  const win = cost => ({
    name: "5 hour", start: new Date(now - 3600000).toISOString(), end: now.toISOString(), estimated: true,
    cost, calls: 3, bySession: [], byProject: [], byModel: [{ name: "mystery-model", cost: 0, unpriced: 2 }], byAgent: { main: cost, subagent: 0 }, cacheMisses: [],
  });
  app.state = baseState({
    windowUse: {
      claude: win(5),
      codex: null,
      copilot: win(2.5),
      gemini: win(4.0),
    },
  });
  app.render();

  const tabValues = get("window-switch").children.map(label => label.children[0].value);
  assert.deepEqual(tabValues, ["claude", "codex", "copilot", "gemini"]);
  assert.equal(get("window-models").children[0].querySelector(".cost").textContent, "No price");

  await app.showProject("harbor");
  const textOf = node => (typeof node === "string" ? node : [node.textContent || "", ...(node.children ?? []).map(textOf)].join(" ")).trim();
  const sheetText = textOf(get("sheet-body"));
  assert.match(sheetText, /claude-opus-5-5: \$14\.20 \(100% across 12 calls\)/);
  assert.match(sheetText, /mystery-model: No price \(2 calls\)/);
  assert.doesNotMatch(sheetText, /mystery-model: \$0\.00/);
  assert.match(sheetText, /Main agent \$10\.00 · Subagents \$4\.20/);
});

test("floating top-right toast styles exist, codex-check hides when Codex is absent, and planAccounts merges seatless default spend", t => {
  assert.match(css, /#status\.toast\s*\{[\s\S]*position:\s*fixed;\s*top:\s*18px;\s*right:\s*22px;/);
  assert.match(css, /@keyframes toast-in/);

  const { app, get } = load();
  app.state = baseState({ accounts: [{ id: "claude-default", kind: "claude", label: "default", isDefault: true, found: true, seats: [] }], codexCheck: { enabled: false } });
  app.render();
  assert.equal(get("codex-check-rows").hidden, true);
  app.state = baseState({
    accounts: [{ id: "codex-default", kind: "codex", label: "default", isDefault: true, found: true, seats: [] }],
    codexCheck: { enabled: false },
  });
  app.render();
  assert.equal(get("codex-check-rows").hidden, false);

  const fs = require("node:fs");
  const { tmpdir } = require("node:os");
  const { openLedger } = require("../desktop/ledger.cjs");
  const dir = fs.mkdtempSync(join(tmpdir(), "uh-merge-seat-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  ledger.setPricer(() => ({ cost: 5, saved: 0 }));
  const defSeat = ledger.upsertSeat({ seat: "org-personal-1", source: "claude", account: null, label: "default", orgName: "Personal", seatTier: "max" });
  const now = new Date("2026-12-04T12:00:00.000Z");
  ledger.insert([
    { source: "claude-code", extId: "a1", at: now.toISOString(), provider: "anthropic", model: "claude-opus-5-5", client: "Claude Code", endpoint: "claude-code", status: 200, session: "s1", project: "p", input: 1000, cached: 0, output: 100 },
    { source: "claude-code", extId: "a2", at: now.toISOString(), provider: "anthropic", model: "claude-opus-5-5", client: "Claude Code", endpoint: "claude-code", status: 200, session: "s2", project: "p", seat: defSeat, input: 1000, cached: 0, output: 100 },
  ]);
  const rep = ledger.report({ now, days: 30, timeZone: "UTC" });
  assert.equal(rep.planAccounts.length, 1);
  assert.equal(rep.planAccounts[0].orgName, "Personal");
  assert.equal(rep.planAccounts[0].value, 10);
});

test("showSession hydrates facts from detail, skips redundant bars for pure subagent or 1-model sessions, and shows swatches when mixed", async () => {
  let detail;
  const { app, get } = load({ sessionDetail: async () => detail });
  const textOf = node => (typeof node === "string" ? node : [node.textContent || "", ...(node.children ?? []).map(textOf)].join(" ")).trim();
  const hasClass = (node, cls) => String(node?.className ?? "").split(/\s+/).includes(cls)
    || (node?.children ?? []).some(ch => typeof ch === "object" && hasClass(ch, cls));

  // Case 1: Opened from Active now pill (partial cost + 0 tokens) for a 100%-subagent single-model session.
  detail = {
    session: "sub-1", source: "codex", project: "codex-ship", branch: "codex/skill",
    firstAt: "2026-12-04T16:40:00.000Z", lastAt: "2026-12-04T16:53:00.000Z",
    cost: 2.73, mainCost: 0, subagentCost: 2.73, calls: 293, input: 1000000, cached: 990000, output: 12000,
    models: [{ model: "gpt-6.1-terra", calls: 293, cost: 2.73, input: 1000000, cached: 990000, output: 12000 }],
    recentCalls: [{ at: "2026-12-04T16:53:00.000Z", model: "gpt-6.1-terra", input: 246800, output: 0, cost: 0.01 }],
  };
  app.showSession({ id: "sub-1", source: "codex", folder: "codex-ship", cost: 0.75, startedAt: "2026-12-04T16:53:00.000Z", input: 0, cached: 0, output: 0 });
  await tick();
  const factsText = textOf(get("sheet-body").children[0]);
  assert.match(factsText, /\$2\.73/);
  assert.doesNotMatch(factsText, /\$0\.75/);
  assert.match(factsText, /13 min/);
  assert.match(factsText, /99%/);
  assert.match(factsText, /Role Subagent/);
  assert.equal(hasClass(get("sheet-body"), "split"), false, "No split bar when mainCost is 0");
  assert.equal(hasClass(get("sheet-body"), "meter"), false, "No redundant 100% meter bar for 1-model session");

  // Case 2: Mixed main + subagent session with 2 models shows legend swatches, percentages, and model meters.
  detail = {
    session: "mix-1", source: "claude-code", project: "harbor", branch: "main",
    firstAt: "2026-12-04T16:00:00.000Z", lastAt: "2026-12-04T16:10:00.000Z",
    cost: 10, mainCost: 7, subagentCost: 3, calls: 12, input: 50000, cached: 25000, output: 2000,
    models: [
      { model: "claude-opus-5-5", calls: 4, cost: 7, input: 30000, cached: 15000, output: 1000 },
      { model: "claude-haiku-5-5", calls: 8, cost: 3, input: 20000, cached: 10000, output: 1000 },
    ],
    recentCalls: [],
  };
  app.showSession({ id: "mix-1", source: "claude-code", folder: "harbor", cost: 10, startedAt: "2026-12-04T16:00:00.000Z", input: 50000, cached: 25000, output: 2000 });
  await tick();
  assert.equal(hasClass(get("sheet-body"), "split"), true);
  assert.equal(hasClass(get("sheet-body"), "key"), true);
  assert.equal(hasClass(get("sheet-body"), "meter"), true);
  assert.match(textOf(get("sheet-body")), /Main agent \$7\.00 \(70%\).*Subagents \$3\.00 \(30%\)/);
});

test("missing branch is omitted from session rows and slide-over facts", async () => {
  const { app, get } = load();
  const textOf = node => (typeof node === "string" ? node : [node.textContent || "", ...(node.children ?? []).map(textOf)].join(" ")).trim();
  app.state = baseState({
    sessions: [
      { id: "ag-1", source: "antigravity", tool: "Antigravity", folder: "OpenAI Usage Tracker", branch: null, model: "gemini-4-hydrogen", startedAt: "2026-12-04T15:00:00.000Z", input: 1000, cached: 500, output: 100, cost: 5 },
    ],
  });
  app.renderActivity();
  assert.doesNotMatch(textOf(get("sessions")), /no branch/i);
  app.showSession({ id: "ag-1", source: "antigravity", folder: "OpenAI Usage Tracker", branch: null, model: "gemini-4-hydrogen", startedAt: "2026-12-04T15:00:00.000Z", input: 1000, cached: 500, output: 100, cost: 5 });
  assert.doesNotMatch(textOf(get("sheet-body")), /No branch/i);
});

test("planner.suggestions includes otherTools (like Antigravity) and renderSuggestions renders observed model breakdown", () => {
  const { suggestions } = require("../desktop/planner.cjs");
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  const agCalls = [
    ...Array.from({ length: 12 }, (_, i) => ({ source: "antigravity", model: "gemini-4-hydrogen", session: "s1", project: "p", input: 100000, cached: 80000, output: 1000, cost: 1.5, at: new Date(now - i * 3600000).toISOString() })),
    ...Array.from({ length: 12 }, (_, i) => ({ source: "antigravity", model: "gemini-4-neon", session: "s2", project: "p", input: 50000, cached: 40000, output: 500, cost: 0.5, at: new Date(now - i * 3600000).toISOString() })),
  ];
  const prices = {
    "gemini-4-hydrogen": { provider: "google", input: 3, output: 15, cacheRead: 0.3 },
    "gemini-4-neon": { provider: "google", input: 0.5, output: 2.5, cacheRead: 0.05 },
  };
  const res = suggestions({ calls: agCalls, readings: [], prices, now, timeZone: "UTC", locale: "en-US" });
  assert.equal(res.otherTools.length, 1);
  assert.equal(res.otherTools[0].source, "antigravity");
  assert.equal(res.otherTools[0].name, "Antigravity");
  assert.equal(res.otherTools[0].models.length, 2);
  assert.match(res.otherTools[0].note, /75% of spend went to gemini-4-hydrogen/);

  const { app, get } = load();
  app.state = baseState();
  app.setSuggested(res);
  app.renderSuggestions();
  const textOf = node => (typeof node === "string" ? node : [node.textContent || "", ...(node.children ?? []).map(textOf)].join(" ")).trim();
  const out = textOf(get("suggest-tools"));
  assert.match(out, /Antigravity/);
  assert.match(out, /Observed · no limit feed/);
  assert.match(out, /gemini-4-hydrogen/);
  assert.match(out, /gemini-4-neon/);
});

test("toast checkmark svg exists and dark mode buttons + white checkmark styles are configured", () => {
  const { existsSync } = require("node:fs");
  assert.ok(existsSync(join(__dirname, "..", "desktop", "check.svg")));
  assert.match(css, /\.btn:not\(\.primary\)\s*\{/);
  assert.match(css, /#status\.toast:not\(\.error\)::before\s*\{\s*background:\s*#FFFFFF;/);
});

test("project(cwd) rolls up in-repo and central git worktrees to parent repo name", () => {
  const { project, sessionProject } = require("../desktop/importers/jsonl.cjs");
  assert.equal(project("/Users/alice/Desktop/UsageHarbor/.claude/worktrees/release-prep"), "UsageHarbor");
  assert.equal(project("/Users/alice/Desktop/UsageHarbor/.worktrees/suggestions-tab/desktop"), "UsageHarbor");
  assert.equal(project("/Users/alice/Desktop/UsageHarbor/worktrees/qa-fixes"), "UsageHarbor");
  assert.equal(project("/Users/alice/Desktop/UsageHarbor/wt/release-prep"), "UsageHarbor");
  assert.equal(project("/Users/alice/Desktop/OpenAI Usage Tracker/wt/app-history-seat"), "OpenAI Usage Tracker");
  assert.equal(project("/Users/alice/Desktop/OpenAI Usage Tracker/wt/suggestions-tab/desktop"), "OpenAI Usage Tracker");
  assert.equal(project("/Users/alice/Desktop/repo/.wt/qa-fixes"), "repo");
  assert.equal(project("/Users/alice/Desktop/UsageHarbor/.t3/worktrees/feat-1"), "UsageHarbor");
  assert.equal(project("/Users/alice/Desktop/UsageHarbor/.git/worktrees/sonar-gate"), "UsageHarbor");
  assert.equal(project("/Users/alice/Desktop/UsageHarbor/.codex/worktrees/branch-a"), "UsageHarbor");
  assert.equal(project("C:\\Users\\alice\\repo\\.claude\\worktrees\\feat-win\\sub"), "repo");
  assert.equal(project("/Users/alice/.codex/worktrees/8a1f2b3c/UsageHarbor"), "UsageHarbor");
  assert.equal(project("/Users/alice/.codex/worktrees/mcp-oauth-code-race/easydash-mcp"), "easydash-mcp");
  assert.equal(project("/Users/alice/.t3/worktrees/UsageHarbor/release-prep"), "UsageHarbor");
  assert.equal(project("/Users/alice/.cursor/worktrees/easydash/qa-fixes"), "easydash");
  assert.equal(project("/Users/alice/conductor/workspaces/easydash/sonar-gate"), "easydash");
  assert.equal(project("/Users/alice/.claude-worktrees/easydash/new-chat"), "easydash");
  assert.equal(project("/Users/alice/worktrees/easydash/feat-1"), "easydash");
  assert.equal(project("/Users/alice/Desktop/UsageHarbor/"), "UsageHarbor");
  assert.equal(project("/"), null);
  assert.equal(project(""), null);

  // sessionProject anchors mid-session subdirectories back to the workspace root, but skips generic roots.
  assert.equal(
    sessionProject("/Users/alice/Desktop/OpenAI Usage Tracker/research_notes/v2 planning", "/Users/alice/Desktop/OpenAI Usage Tracker"),
    "OpenAI Usage Tracker",
  );
  assert.equal(
    sessionProject("/Users/alice/Desktop/GreenEnergy/frontend/src/layout", "/Users/alice/Desktop/GreenEnergy"),
    "GreenEnergy",
  );
  assert.equal(sessionProject("/Users/alice/Desktop/ProjectA", "/Users/alice/Desktop"), "ProjectA");
  assert.equal(sessionProject("/Users/alice/Desktop/ProjectA", "/Users/alice"), "ProjectA");
});

test("worktree-project-v2 migration clears worktree states and multi-project session states, repairs duplicate rows, and locks afterwards", t => {
  const { mkdtempSync, rmSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { openLedger } = require("../desktop/ledger.cjs");
  const dir = mkdtempSync(join(tmpdir(), "harbor-wt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "ledger.sqlite");

  const first = openLedger(dbPath);
  const sampleRow = (extId, project, session = "s-wt-1") => ({
    source: "claude-code", extId, at: "2026-12-04T10:00:00.000Z", provider: "anthropic",
    model: "claude-sonnet-5-5", client: "Claude Code", project, branch: project,
    session, endpoint: "claude-code", status: 200, input: 1000, cached: 0, cacheWrite: 0,
    cacheWrite1h: 0, output: 100, knownCost: 5,
  });
  first.commitImport({
    rows: [
      sampleRow("msg_wt_1", "release-prep", "s-wt-1"),
      sampleRow("msg_multi_1", "OpenAI Usage Tracker", "sess-multi-1"),
      sampleRow("msg_multi_2", "v2 planning", "sess-multi-1"),
      {
        source: "crush", extId: "crush:ses-c1:0", at: "2026-12-04T10:00:00.000Z", provider: null,
        model: "claude-sonnet-5-5", client: "Crush", project: "kept-project", branch: null,
        session: "ses-c1", endpoint: "crush", status: 200, input: null, cached: null, cacheWrite: null,
        cacheWrite1h: 0, output: null, knownCost: 0.6, granularity: "session",
      },
    ],
    states: {
      "claude:/Users/alice/.claude/projects/foo--claude-worktrees-release-prep/s.jsonl": { offset: 42 },
      "claude:/Users/alice/.claude/projects/main-repo/sess-multi-1.jsonl": { offset: 88 },
      "claude:/Users/alice/.claude/projects/foo/other.jsonl": { offset: 99 },
      "crush:/Users/alice/UsageHarbor/.claude/worktrees/feat-branch/.crush/crush.db": { sessions: { "ses-c1": [1796000100, 600000] } },
    },
  });
  // Simulate a ledger that ran v1 migration already (with worktree-project-v1 done) before v2 landed.
  first.close();
  const { DatabaseSync } = require("node:sqlite");
  const raw = new DatabaseSync(dbPath);
  raw.prepare("INSERT OR REPLACE INTO saved (name, value) VALUES ('worktree-project-v1', 'done')").run();
  raw.prepare("DELETE FROM saved WHERE name = 'worktree-project-v2'").run();
  raw.close();

  const migrated = openLedger(dbPath);
  const states = migrated.getStates();
  assert.equal("claude:/Users/alice/.claude/projects/foo--claude-worktrees-release-prep/s.jsonl" in states, false);
  assert.equal("claude:/Users/alice/.claude/projects/main-repo/sess-multi-1.jsonl" in states, false);
  assert.equal(states["claude:/Users/alice/.claude/projects/foo/other.jsonl"].offset, 99);
  // Cumulative Crush state checkpoint and existing unregistered project stay untouched during DB migration.
  assert.deepEqual(states["crush:/Users/alice/UsageHarbor/.claude/worktrees/feat-branch/.crush/crush.db"], {
    sessions: { "ses-c1": [1796000100, 600000] },
  });

  // Re-importing with normalized project updates calls + rollup cleanly.
  migrated.commitImport({
    rows: [
      sampleRow("msg_wt_1", "UsageHarbor", "s-wt-1"),
      sampleRow("msg_multi_2", "OpenAI Usage Tracker", "sess-multi-1"),
    ],
  });
  const now = new Date("2026-12-04T12:00:00.000Z");
  const firstRep = migrated.report({ now, days: 7, timeZone: "UTC" });
  const projects = firstRep.projects.map(p => p.name).sort((a, b) => a.localeCompare(b));
  assert.deepEqual(projects, ["kept-project", "OpenAI Usage Tracker", "UsageHarbor"]);
  assert.equal(firstRep.projects.find(p => p.name === "kept-project").cost, 0.6);

  // After finishing repair, normal duplicate insertion must not overwrite existing project.
  migrated.finishProjectRepair();
  migrated.commitImport({ rows: [sampleRow("msg_wt_1", "other-proj", "s-wt-1")] });
  const afterFinish = migrated.report({ now, days: 7, timeZone: "UTC" }).projects.map(p => p.name).sort((a, b) => a.localeCompare(b));
  assert.deepEqual(afterFinish, ["kept-project", "OpenAI Usage Tracker", "UsageHarbor"]);
  migrated.close();
});

test("Crush repair uses registry entries for custom data_dir, external data_dir, and worktree DBs", async t => {
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { DatabaseSync } = require("node:sqlite");
  const { openLedger } = require("../desktop/ledger.cjs");
  const { importCrush } = require("../desktop/importers/crush.cjs");

  const home = mkdtempSync(join(tmpdir(), "harbor-crush-repair-"));
  const dbPath = join(home, "ledger.sqlite");
  const dbsToClose = [];
  let ledger = null;
  t.after(() => {
    for (const db of dbsToClose) {
      try { db.close(); } catch {}
    }
    ledger?.close();
    rmSync(home, { recursive: true, force: true });
  });

  const makeCrushDb = (file, sessionId, cost, updatedAt) => {
    mkdirSync(join(file, ".."), { recursive: true });
    const db = new DatabaseSync(file);
    dbsToClose.push(db);
    db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_session_id TEXT, title TEXT, message_count INTEGER,
      prompt_tokens INTEGER, completion_tokens INTEGER, cost REAL, updated_at INTEGER, created_at INTEGER);
      CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, parts TEXT, model TEXT,
      created_at INTEGER, updated_at INTEGER);`);
    db.prepare("INSERT INTO sessions VALUES (?, NULL, 's', 1, 100, 10, ?, ?, 1796000000)").run(sessionId, cost, updatedAt);
    db.prepare("INSERT INTO messages VALUES ('m1', ?, 'assistant', '[]', 'claude-sonnet-5', 1796000001, 1796000001)").run(sessionId);
    db.close();
  };

  const ts = Math.floor(Date.parse("2026-12-04T10:00:00.000Z") / 1000);
  const customDb = join(home, "work", "app", ".state", "crush.db");
  const extDb = join(home, "shared", ".crush", "crush.db");
  const wtDir = join(home, "UsageHarbor", ".claude", "worktrees", "feat-branch");
  const wtDb = join(wtDir, ".crush", "crush.db");
  const unregDb = join(home, "unregistered", ".crush", "crush.db");
  const extraCustomDb = join(home, "extra-custom", ".state", "crush.db");
  makeCrushDb(customDb, "ses-custom", 0.5, ts);
  makeCrushDb(extDb, "ses-ext", 0.4, ts);
  makeCrushDb(wtDb, "ses-wt", 0.6, ts);
  makeCrushDb(extraCustomDb, "ses-extra", 0.3, ts);

  const regFile = join(home, ".local", "share", "crush", "projects.json");
  mkdirSync(join(regFile, ".."), { recursive: true });
  writeFileSync(regFile, JSON.stringify({
    projects: [
      { path: join(home, "work", "app"), data_dir: ".state" },
      { path: join(home, "work", "other"), data_dir: join(home, "shared", ".crush") },
      { path: wtDir, data_dir: ".crush" },
    ],
  }));

  const row = (extId, session, project, knownCost) => ({
    source: "crush", extId, at: "2026-12-04T10:00:00.000Z", provider: null,
    model: "claude-sonnet-5", client: "Crush", project, branch: null,
    session, endpoint: "crush", status: 200, input: null, cached: null, cacheWrite: null,
    cacheWrite1h: 0, output: null, knownCost, granularity: "session",
  });

  const first = openLedger(dbPath);
  first.commitImport({
    rows: [
      row("crush:ses-custom:0", "ses-custom", "app", 0.5),
      row("crush:ses-ext:0", "ses-ext", "other", 0.4),
      row("crush:ses-wt:0", "ses-wt", "feat-branch", 0.6),
      row("crush:ses-unreg:0", "ses-unreg", "kept-project", 0.2),
      row("crush:ses-extra:0", "ses-extra", "app-extra", 0.3),
    ],
    states: {
      [`crush:${customDb}`]: { sessions: { "ses-custom": [ts, 500000] } },
      [`crush:${extDb}`]: { sessions: { "ses-ext": [ts, 400000] } },
      [`crush:${wtDb}`]: { sessions: { "ses-wt": [ts, 600000] } },
      [`crush:${unregDb}`]: { sessions: { "ses-unreg": [ts, 200000] } },
      [`crush:${extraCustomDb}`]: { sessions: { "ses-extra": [ts, 300000] } },
    },
  });
  first.close();

  const raw = new DatabaseSync(dbPath);
  dbsToClose.push(raw);
  raw.prepare("INSERT OR REPLACE INTO saved (name, value) VALUES ('worktree-project-v1', 'done')").run();
  raw.prepare("DELETE FROM saved WHERE name = 'worktree-project-v2'").run();
  raw.close();

  ledger = openLedger(dbPath);
  await importCrush({
    home, env: {}, platform: "darwin", state: ledger.getStates(), onProgress() {},
    extra: [{ source: "crush", path: join(home, "extra-custom", ".state"), label: "Extra" }],
    commit: (batch) => ledger.commitImport(batch),
  });

  const now = new Date("2026-12-04T12:00:00.000Z");
  const projectsAfterRepair = new Map(ledger.report({ now, days: 7, timeZone: "UTC" }).projects.map(p => [p.name, p.cost]));
  assert.equal(projectsAfterRepair.get("app"), 0.5);
  assert.equal(projectsAfterRepair.get("other"), 0.4);
  assert.equal(projectsAfterRepair.get("UsageHarbor"), 0.6);
  assert.equal(projectsAfterRepair.get("kept-project"), 0.2);
  assert.equal(projectsAfterRepair.get("app-extra"), 0.3);
  assert.equal(projectsAfterRepair.has(".state"), false);
  assert.equal(projectsAfterRepair.has("shared"), false);
  assert.equal(projectsAfterRepair.has("feat-branch"), false);

  // Subsequent cost growth in the worktree DB emits only the $0.30 delta against the preserved checkpoint.
  const writer = new DatabaseSync(wtDb);
  dbsToClose.push(writer);
  writer.prepare("UPDATE sessions SET cost = 0.9, updated_at = ? WHERE id = 'ses-wt'").run(ts + 60);
  writer.close();
  await importCrush({
    home, env: {}, platform: "darwin", state: ledger.getStates(), onProgress() {},
    commit: (batch) => ledger.commitImport(batch),
  });
  const afterGrowth = new Map(ledger.report({ now, days: 7, timeZone: "UTC" }).projects.map(p => [p.name, p.cost]));
  assert.ok(Math.abs(afterGrowth.get("UsageHarbor") - 0.9) < 1e-6);
});

test("planAccounts keeps seatless added folders separate from default and never merges into seats lacking metadata", t => {
  const { mkdtempSync, rmSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { openLedger } = require("../desktop/ledger.cjs");
  const dir = mkdtempSync(join(tmpdir(), "harbor-plans-"));
  const ledger = openLedger(join(dir, "ledger.sqlite"));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const now = new Date("2026-12-04T12:00:00.000Z");
  const longAccount = "w".repeat(65);
  ledger.insert([
    { source: "claude-code", extId: "p-def", at: "2026-12-04T09:00:00.000Z", provider: "anthropic",
      model: "claude-sonnet-5-5", client: "Claude Code", endpoint: "claude-code", status: 200,
      input: 1000, cached: 0, output: 100, knownCost: 10, account: null, seat: null },
    { source: "claude-code", extId: "p-work-seatless", at: "2026-12-04T09:10:00.000Z", provider: "anthropic",
      model: "claude-sonnet-5-5", client: "Claude Code", endpoint: "claude-code", status: 200,
      input: 1000, cached: 0, output: 100, knownCost: 15, account: "work", seat: null },
    { source: "claude-code", extId: "p-long-seatless", at: "2026-12-04T09:15:00.000Z", provider: "anthropic",
      model: "claude-sonnet-5-5", client: "Claude Code", endpoint: "claude-code", status: 200,
      input: 1000, cached: 0, output: 100, knownCost: 25, account: longAccount, seat: null },
    { source: "codex", extId: "o-def", at: "2026-12-04T09:20:00.000Z", provider: "openai",
      model: "gpt-5", client: "Codex", endpoint: "codex", status: 200,
      input: 1000, cached: 0, output: 100, knownCost: 10, account: null, seat: null },
    { source: "codex", extId: "o-work-orphan-seat", at: "2026-12-04T09:30:00.000Z", provider: "openai",
      model: "gpt-5", client: "Codex", endpoint: "codex", status: 200,
      input: 1000, cached: 0, output: 100, knownCost: 20, account: "work", seat: "aaaaaaaaaaaaaaaa" },
  ]);
  ledger.setPlan("anthropic:account:work", 30);
  ledger.setPlan(`anthropic:account:${longAccount}`, 45);

  const accounts = ledger.report({ now, days: 30, timeZone: "UTC" }).planAccounts;
  const anthWork = accounts.find(a => a.key === "anthropic:account:work");
  const anthLong = accounts.find(a => a.key === `anthropic:account:${longAccount}`);
  const anthDef = accounts.find(a => a.key === "anthropic:default");
  const openWork = accounts.find(a => a.key === "openai:aaaaaaaaaaaaaaaa");
  const openDef = accounts.find(a => a.key === "openai:default");

  assert.equal(anthWork?.label, "work");
  assert.equal(anthWork?.value, 15);
  assert.equal(anthWork?.monthly, 30);
  assert.equal(anthLong?.label, longAccount);
  assert.equal(anthLong?.value, 25);
  assert.equal(anthLong?.monthly, 45);
  assert.equal(anthDef?.label, "Default");
  assert.equal(anthDef?.value, 10);
  assert.equal(openWork?.value, 20);
  assert.equal(openDef?.value, 10);
});
