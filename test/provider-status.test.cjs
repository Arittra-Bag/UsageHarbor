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
  const rate = header => check(endpoint.url, endpoint.component, { now, fetch: async () => response(null, { status: 429, headers: { "Retry-After": header } }) });
  assert.deepEqual(await rate("10"), { retryAt: now + EVERY });
  assert.deepEqual(await rate("3600"), { retryAt: now + 3600000 });
  assert.deepEqual(await rate("Sat, 05 Dec 2026 02:00:00 GMT"), { retryAt: now + 7200000 });
  assert.deepEqual(await rate("invalid"), { retryAt: now + EVERY });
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
