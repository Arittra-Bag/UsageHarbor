"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { ENDPOINTS, EVERY, MAX_BYTES, check } = require("../desktop/provider-status.cjs");

const endpoint = ENDPOINTS.claude;
const response = (body, options = {}) => new Response(body, options);
const run = (body, options = {}) => check(endpoint.url, endpoint.component, { fetch: async () => response(body), ...options });

test("only the relevant component determines the incident indicator", async () => {
  const body = JSON.stringify({ components: [{ name: "Other", status: "major_outage" }, { name: "Claude Code", status: "operational" }] });
  assert.deepEqual(await run(body), { incident: false });
  assert.deepEqual(await run(body.replace('"operational"', '"partial_outage"')), { incident: true });
  await assert.rejects(run(JSON.stringify({ components: [{ name: "Other", status: "operational" }] })), /unavailable/);
  await assert.rejects(run("not JSON"));
});

test("requests use fixed endpoints and reject redirects", async () => {
  let called = false;
  await assert.rejects(check("https://example.com/api", "Claude Code", { fetch: async () => { called = true; } }), /Unknown/);
  assert.equal(called, false);
  await check(endpoint.url, endpoint.component, { fetch: async (url, options) => {
    assert.equal(url, endpoint.url);
    assert.equal(options.redirect, "error");
    assert.deepEqual(options.headers, { "User-Agent": "UsageHarbor" });
    return response(JSON.stringify({ components: [{ name: "Claude Code", status: "operational" }] }));
  } });
});

test("timeout aborts a stalled request and oversized responses are rejected", async () => {
  await assert.rejects(check(endpoint.url, endpoint.component, { timeout: 5, fetch: (_url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("aborted")));
  }) }), /aborted/);
  await assert.rejects(run("x".repeat(MAX_BYTES + 1)), /too large/);
});

test("rate limits honor Retry-After seconds and HTTP dates with a minimum interval", async () => {
  const now = Date.parse("2026-12-05T00:00:00Z");
  const rate = header => check(endpoint.url, endpoint.component, { now: () => now, fetch: async () => response(null, { status: 429, headers: { "Retry-After": header } }) });
  assert.deepEqual(await rate("10"), { retryAt: now + EVERY });
  assert.deepEqual(await rate("3600"), { retryAt: now + 3600000 });
  assert.deepEqual(await rate("Sat, 05 Dec 2026 02:00:00 GMT"), { retryAt: now + 7200000 });
  assert.deepEqual(await rate("invalid"), { retryAt: now + EVERY });
  assert.deepEqual(await rate("9".repeat(400)), { retryAt: now + 24 * 60 * 60 * 1000 });
  assert.deepEqual(await rate("Fri, 04 Dec 2026 00:00:00 GMT"), { retryAt: now + EVERY });
});

test("rate limits cap distant HTTP dates at 24 hours", async () => {
  const now = Date.parse("2026-12-05T00:00:00Z");
  const result = await check(endpoint.url, endpoint.component, { now: () => now, fetch: async () => response(null, { status: 429, headers: { "Retry-After": "Mon, 07 Dec 2026 00:00:00 GMT" } }) });
  assert.deepEqual(result, { retryAt: now + 24 * 60 * 60 * 1000 });
});

test("GitHub Copilot is matched to its own component", async () => {
  const github = ENDPOINTS.copilot;
  assert.deepEqual(await check(github.url, github.component, { fetch: async () => response(JSON.stringify({ components: [{ name: "Copilot", status: "degraded_performance" }] })) }), { incident: true });
});

test("the refresh gate is opt-in and persists rate limits across refreshes", async () => {
  const vm = require("node:vm");
  const source = require("node:fs").readFileSync(require.resolve("../desktop/main.cjs"), "utf8");
  const refresh = source.match(/async function refreshProviderStatus\(\) \{[\s\S]*?\n\}/)[0];
  let now = 1000000;
  let calls = 0;
  let settings = { providerStatus: false, statusNext: {} };
  const context = {
    get settings() { return settings; }, statusReadings: {}, statusRunning: new Set(),
    providerStatus: { ENDPOINTS: { claude: endpoint }, EVERY, check: async () => { calls++; return { retryAt: now + 3600000 }; } },
    Date: { now: () => now }, saveSettings: change => { settings = { ...settings, ...change }; }, notify: () => {},
  };
  const runRefresh = vm.runInNewContext(`${refresh}; refreshProviderStatus`, context);
  await runRefresh();
  assert.equal(calls, 0);
  settings.providerStatus = true;
  await runRefresh();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(settings.statusNext.claude, now + 3600000);
  now += EVERY;
  await runRefresh();
  assert.equal(calls, 1);
  now += 3600000;
  await runRefresh();
  assert.equal(calls, 2);
});


test("a delayed rate-limit response starts a numeric Retry-After at receipt", async () => {
  let now = 1000000;
  const result = await check(endpoint.url, endpoint.component, { now: () => now, fetch: async () => {
    now += 9000;
    return response(null, { status: 429, headers: { "Retry-After": "3600" } });
  } });
  assert.deepEqual(result, { retryAt: 1000000 + 9000 + 3600000 });
});

test("rate-limit and error responses abort and cancel their streaming bodies", async () => {
  for (const status of [429, 500]) {
    let cancelled = false;
    let signal;
    const body = new ReadableStream({ cancel() { cancelled = true; } });
    const result = check(endpoint.url, endpoint.component, { fetch: async (_url, options) => {
      signal = options.signal;
      return response(body, { status });
    } });
    if (status === 429) await result;
    else await assert.rejects(result, /request failed/);
    assert.equal(signal.aborted, true);
    assert.equal(cancelled, true);
  }
});

test("the setting saves the choice, starts checks and clears readings when disabled", () => {
  const vm = require("node:vm");
  const source = require("node:fs").readFileSync(require.resolve("../desktop/main.cjs"), "utf8");
  const setting = source.match(/function setSetting\(name, value\) \{[\s\S]*?\n\}/)[0];
  let starts = 0;
  let saved;
  const context = {
    statusReadings: { claude: true }, saveSettings: value => { saved = value; },
    refreshProviderStatus: () => { starts++; }, notify: () => {}, refreshSummary: () => {},
  };
  const setSetting = vm.runInNewContext(`${setting}; setSetting`, context);
  assert.throws(() => setSetting("providerStatus", "yes"), /Unknown setting/);
  setSetting("providerStatus", true);
  assert.equal(saved.providerStatus, true);
  assert.equal(starts, 1);
  setSetting("providerStatus", false);
  assert.equal(saved.providerStatus, false);
  assert.equal(Object.keys(context.statusReadings).length, 0);
  assert.equal(starts, 1);
});


test("incident indicators map both Copilot sources and exclude unused providers", () => {
  const vm = require("node:vm");
  const source = require("node:fs").readFileSync(require.resolve("../desktop/main.cjs"), "utf8");
  assert.match(source, /providerStatus: settings\.providerStatus \? recentProviderStatus\(statusReadings, ledger\.recentSources/);
  const filter = source.match(/function recentProviderStatus\(readings, rows\) \{[\s\S]*?\n\}/)[0];
  const recentProviderStatus = vm.runInNewContext(`${filter}; recentProviderStatus`, { HOME_SOURCES: { claude: "claude-code" } });
  const readings = { claude: true, copilot: true };
  assert.equal(JSON.stringify(recentProviderStatus(readings, [{ source: "claude-code" }, { source: "copilot-chat" }])), JSON.stringify(readings));
  assert.equal(JSON.stringify(recentProviderStatus(readings, [{ source: "copilot" }])), JSON.stringify({ copilot: true }));
  assert.equal(JSON.stringify(recentProviderStatus(readings, [])), "{}");
});


test("only a saved boolean true enables status requests", async () => {
  const vm = require("node:vm");
  const source = require("node:fs").readFileSync(require.resolve("../desktop/main.cjs"), "utf8");
  const read = source.match(/function readSettings\(\) \{[\s\S]*?\n\}/)[0];
  const refresh = source.match(/async function refreshProviderStatus\(\) \{[\s\S]*?\n\}/)[0];
  const constants = [...source.matchAll(/^const ([A-Z_]+) = (\[[^\n]*\]);$/gm)]
    .filter(([, name]) => new RegExp(`\\b${name}\\b`).test(read)).map(([declaration]) => declaration).join("\n");
  let saved;
  let calls = 0;
  const context = { DEFAULTS: { providerStatus: false, sources: {} }, directory: "/fixture", join: (...parts) => parts.join("/"),
    readFileSync: () => JSON.stringify(saved), remote: {}, statusReadings: {}, statusRunning: new Set(),
    providerStatus: { ENDPOINTS: { claude: endpoint }, EVERY, check: async () => { calls++; return { incident: false }; } },
    saveSettings: () => {}, notify: () => {} };
  const readSettings = vm.runInNewContext(`${constants}\n${read}; readSettings`, context);
  const runRefresh = vm.runInNewContext(`${refresh}; refreshProviderStatus`, context);
  for (const value of ["false", "true", 1, {}, null, false]) {
    saved = { providerStatus: value, fixtureMarker: true };
    context.settings = readSettings();
    assert.equal(context.settings.fixtureMarker, true);
    assert.equal(context.settings.providerStatus, false);
    await runRefresh();
  }
  assert.equal(calls, 0);
  saved = { providerStatus: true, fixtureMarker: true };
  context.settings = readSettings();
  assert.equal(context.settings.fixtureMarker, true);
  assert.equal(context.settings.providerStatus, true);
  await runRefresh();
  assert.equal(calls, 1);
});


test("recent sources exclude future calls without hiding an earlier recent call", () => {
  const { openLedger } = require("../desktop/ledger.cjs");
  const ledger = openLedger(":memory:");
  try {
    const now = Date.parse("2026-12-06T12:00:00Z");
    const day = 86400000;
    ledger.setPricer(() => ({ cost: null, saved: null }));
    ledger.insert([
      { source: "claude-code", at: new Date(now - day).toISOString(), endpoint: "x", status: 200, input: 1 },
      { source: "claude-code", at: new Date(now + day).toISOString(), endpoint: "x", status: 200, input: 1 },
      { source: "copilot-chat", at: new Date(now - 7 * day).toISOString(), endpoint: "x", status: 200, input: 1 },
      { source: "copilot", at: new Date(now - 7 * day - 1).toISOString(), endpoint: "x", status: 200, input: 1 },
      // Only a future call names copilot inside the window's sources, so a missing upper bound shows up here.
      { source: "copilot", at: new Date(now + day).toISOString(), endpoint: "x", status: 200, input: 1 },
    ]);
    const sources = ledger.recentSources(new Date(now - 7 * day).toISOString(), new Date(now).toISOString());
    assert.deepEqual(sources.map(row => row.source).sort(), ["claude-code", "copilot-chat"]);
  } finally { ledger.close(); }
});

test("an incident banner appears even without a limit reading", () => {
  const vm = require("node:vm");
  const fs = require("node:fs");
  const source = fs.readFileSync(require.resolve("../desktop/app.js"), "utf8");
  const html = fs.readFileSync(require.resolve("../desktop/index.html"), "utf8");
  assert.match(html, /id="provider-status-banner"[^>]*hidden/);
  assert.match(source, /function renderOverview\(\) \{[\s\S]*?renderProviderStatus\(\)/);
  const render = source.match(/function renderProviderStatus\(\) \{[\s\S]*?\n\}/)[0];
  const node = { hidden: true, textContent: "" };
  const context = { state: { limits: {}, providerStatus: { claude: true, copilot: false } },
    LIMIT_TOOLS: [["claude", "claude-code", "Claude Code"], ["copilot", "copilot", "Copilot CLI"]], get: () => node };
  const run = vm.runInNewContext(`${render}; renderProviderStatus`, context);
  run();
  assert.equal(node.hidden, false);
  assert.match(node.textContent, /Claude Code/);
  context.state.providerStatus = { claude: false };
  run();
  assert.equal(node.hidden, true);
});


test("incident banner uses the shared limit mapping after provider summary integration", () => {
  const vm = require("node:vm");
  const source = require("node:fs").readFileSync(require.resolve("../desktop/app.js"), "utf8");
  const render = source.match(/function renderProviderStatus\(\) \{[\s\S]*?\n\}/)[0];
  const node = { hidden: true, textContent: "" };
  const context = { state: { providerStatus: { claude: true } },
    limitTools: () => [["claude", "claude-code", "Claude Code"]], get: () => node };
  vm.runInNewContext(`${render}; renderProviderStatus()`, context);
  assert.equal(node.hidden, false);
  assert.match(node.textContent, /Claude Code/);
});
