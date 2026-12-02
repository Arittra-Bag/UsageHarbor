"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { checkCodex } = require("../desktop/codex-check.cjs");

const posix = { skip: process.platform === "win32" && "the stub is a POSIX script" };

// A stand-in for `codex app-server`: one JSON message per line. It answers from config.json in the temporary
// CODEX_HOME it is given (or its own folder) and logs what it was sent there.
const STUB = `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const { join } = require("node:path");
const home = process.env.CODEX_HOME ?? __dirname;
const config = require(join(home, "config.json"));
const log = entry => appendFileSync(join(home, "log.jsonl"), JSON.stringify(entry) + "\\n");
const write = message => process.stdout.write(JSON.stringify(message) + "\\n");
log({ pid: process.pid, args: process.argv.slice(2), home: process.env.CODEX_HOME ?? null });
if (config.exit) process.exit(2);
let ready = false, buffer = "";
process.stdin.setEncoding("utf8").on("data", chunk => {
  buffer += chunk;
  for (let end; (end = buffer.indexOf("\\n")) >= 0; buffer = buffer.slice(end + 1)) {
    const message = JSON.parse(buffer.slice(0, end));
    log({ method: message.method, params: message.params ?? null, jsonrpc: "jsonrpc" in message });
    if (config.silent) continue;
    if (message.method === "initialize") write({ id: message.id, result: { userAgent: config.userAgent, codexHome: "/", platformFamily: "unix", platformOs: "macos" } });
    else if (message.method === "initialized") { ready = true; write({ method: "account/updated", params: { authMode: "chatgpt" } }); write({ id: 2, method: "server/request", params: {} }); }
    else if (!ready) write({ id: message.id, error: { code: -32600, message: "Not initialized" } });
    else if (config.results[message.method]) write({ id: message.id, result: config.results[message.method] });
    else write({ id: message.id, error: config.errors?.[message.method] ?? { code: -32600, message: "Invalid request: unknown variant \`" + message.method + "\`" } });
  }
});
`;

const LIMITS = {
  rateLimits: {
    limitId: "codex", limitName: null, planType: "pro",
    primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1796212800 },
    secondary: { usedPercent: 7, windowDurationMins: 10080, resetsAt: 1796731200 },
    credits: { hasCredits: true, unlimited: false, balance: "12.50" },
  },
  rateLimitsByLimitId: null, accountId: "acct-fixture",
  // Two banked resets, one without an expiry, and one already used.
  rateLimitResetCredits: { availableCount: 2, credits: [
    { id: "reset-1", resetType: "codexRateLimits", status: "available", grantedAt: 1796000000, expiresAt: 1796900000, title: "Fixture reset", description: "For the fixture" },
    { id: "reset-2", resetType: "codexRateLimits", status: "available", grantedAt: 1796000000, expiresAt: null, title: "Fixture reset", description: null },
    { id: "reset-3", resetType: "codexRateLimits", status: "redeemed", grantedAt: 1795000000, expiresAt: 1796900000, title: "Used", description: null },
  ] },
};
const ACCOUNT = { account: { type: "chatgpt", email: "fixture@example.com", planType: "pro", workspaceName: "Fixture Team" }, requiresOpenaiAuth: true };

// One stub for the whole file: macOS checks a new executable on its first run, which can take longer than a
// short timeout, so only the first test (with the default 10 seconds) pays for that.
const stubDir = mkdtempSync(join(tmpdir(), "harbor codex stub "));
const codexPath = join(stubDir, "codex");
writeFileSync(codexPath, STUB);
chmodSync(codexPath, 0o755);
test.after(() => rmSync(stubDir, { recursive: true, force: true }));

function stub(t, config = {}, codexHome = mkdtempSync(join(tmpdir(), "harbor codex home "))) {
  if (codexHome !== stubDir) t.after(() => rmSync(codexHome, { recursive: true, force: true }));
  writeFileSync(join(codexHome, "config.json"), JSON.stringify({
    userAgent: "usage-harbor/0.171.0 (Mac OS 26.2.0; arm64) unknown (usage-harbor; 1.0.5)",
    results: { "account/rateLimits/read": LIMITS, "account/read": ACCOUNT }, ...config }));
  const log = () => readFileSync(join(codexHome, "log.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  return { codexPath, codexHome, log, methods: () => log().slice(1).map(entry => entry.method) };
}

async function stopped(pid) {
  for (let tries = 0; tries < 150; tries++) {
    try { process.kill(pid, 0); } catch { return true; }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return false;
}

test("reads limits and account through the app-server without a thread or turn", posix, async t => {
  const s = stub(t);
  const before = Date.now();
  const result = await checkCodex(s);
  assert.ok(Date.parse(result.observedAt) >= before - 1000 && Date.parse(result.observedAt) <= Date.now());
  assert.deepEqual(result, {
    origin: "codex-check", observedAt: result.observedAt,
    windows: [
      { name: "5 hour", usedPercent: 42, resetsAt: new Date(1796212800000).toISOString(), windowMinutes: 300 },
      { name: "weekly", usedPercent: 7, resetsAt: new Date(1796731200000).toISOString(), windowMinutes: 10080 },
    ],
    planType: "pro", credits: { hasCredits: true, unlimited: false, balance: "12.50" },
    // Only the count, type and expiry of available resets: no ids, titles or grant times.
    resetCredits: { count: 2, credits: [{ type: "codexRateLimits", expiresAt: new Date(1796900000000).toISOString() }, { type: "codexRateLimits", expiresAt: null }] },
    account: { id: "acct-fixture", email: "fixture@example.com", workspace: "Fixture Team" },
  });
  const [start, ...sent] = s.log();
  assert.deepEqual(start.args, ["app-server"]);
  assert.equal(start.home, s.codexHome);
  assert.deepEqual(sent.map(entry => entry.method), ["initialize", "initialized", "account/rateLimits/read", "account/read"]);
  assert.equal(sent[0].params.clientInfo.name, "usage-harbor");
  assert.deepEqual(sent[2].params, null);
  assert.deepEqual(sent[3].params, { refreshToken: false });
  assert.ok(sent.every(entry => entry.jsonrpc === false));
  assert.equal(await stopped(start.pid), true);
});

test("leaves CODEX_HOME alone when no home is given", posix, async t => {
  const s = stub(t, {}, stubDir);
  const had = process.env.CODEX_HOME;
  delete process.env.CODEX_HOME;
  t.after(() => { if (had !== undefined) process.env.CODEX_HOME = had; });
  assert.equal((await checkCodex({ codexPath })).origin, "codex-check");
  assert.equal(s.log()[0].home, null);
});

test("a missing codex is reported, not thrown", async () => {
  assert.deepEqual(await checkCodex({ codexPath: join(tmpdir(), "harbor-no-such-folder", "codex") }), { error: "codex-missing" });
});

test("a codex older than 0.48.0 is reported before any limits request", posix, async t => {
  const s = stub(t, { userAgent: "usage-harbor/0.47.0 (Mac OS 26.2.0; arm64) unknown" });
  assert.deepEqual(await checkCodex(s), { error: "codex-too-old" });
  assert.deepEqual(s.methods(), ["initialize"]);
  assert.equal(await stopped(s.log()[0].pid), true);
});

test("a codex that does not know the limits method is too old", posix, async t => {
  const s = stub(t, { userAgent: "custom build", results: {} });
  assert.deepEqual(await checkCodex(s), { error: "codex-too-old" });
  assert.equal(await stopped(s.log()[0].pid), true);
});

test("a silent codex times out and is killed", posix, async t => {
  const s = stub(t, { silent: true });
  assert.deepEqual(await checkCodex({ ...s, timeoutMs: 1000 }), { error: "timeout" });
  assert.equal(await stopped(s.log()[0].pid), true);
});

test("a limits error or an early exit comes back as codex-error", posix, async t => {
  const refused = stub(t, { results: {}, errors: { "account/rateLimits/read": { code: -32600, message: "chatgpt authentication required to read rate limits" } } });
  assert.deepEqual(await checkCodex(refused),
    { error: "codex-error", message: "chatgpt authentication required to read rate limits" });
  assert.equal(await stopped(refused.log()[0].pid), true);
  const crashed = stub(t, { exit: true });
  assert.deepEqual(await checkCodex(crashed), { error: "codex-error", message: "Codex stopped before it answered" });
});

test("limits still come back when account/read fails or the answer is sparse", posix, async t => {
  const s = stub(t, { results: { "account/rateLimits/read": { rateLimits: { primary: { usedPercent: 3 }, secondary: null } } } });
  const result = await checkCodex(s);
  assert.deepEqual(result.windows, [{ name: "weekly", usedPercent: 3, resetsAt: null, windowMinutes: null }]);
  // A Codex from before banked resets sends no rateLimitResetCredits.
  assert.deepEqual({ planType: result.planType, credits: result.credits, resetCredits: result.resetCredits, account: result.account },
    { planType: null, credits: null, resetCredits: null, account: { id: null, email: null, workspace: null } });
  assert.deepEqual(s.methods().slice(2), ["account/rateLimits/read", "account/read"]);
  // Only the count when Codex lists no credits.
  const counted = stub(t, { results: { "account/rateLimits/read": { ...LIMITS, rateLimitResetCredits: { availableCount: 1, credits: null } } } });
  assert.deepEqual((await checkCodex(counted)).resetCredits, { count: 1, credits: null });
});

test("the module cannot open files, so it cannot read a login", () => {
  const source = readFileSync(join(__dirname, "..", "desktop", "codex-check.cjs"), "utf8");
  assert.doesNotMatch(source, /node:fs|require\(["']fs["']\)|auth\.json|thread\/|turn\//);
});

test("an aborted check stops the child at once", posix, async t => {
  const s = stub(t, { silent: true });
  const controller = new AbortController();
  const pending = checkCodex({ ...s, timeoutMs: 5000, signal: controller.signal });
  // Abort once the stub has started and logged its pid, so a slow runner still has a child to stop.
  while (!existsSync(join(s.codexHome, "log.jsonl"))) await new Promise(resolve => setTimeout(resolve, 20));
  controller.abort();
  const started = Date.now();
  assert.deepEqual(await pending, { error: "aborted" });
  assert.ok(Date.now() - started < 2000);
  assert.ok(await stopped(s.log()[0].pid));
  assert.deepEqual(await checkCodex({ ...s, signal: AbortSignal.abort() }), { error: "aborted" });
});
