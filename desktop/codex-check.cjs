"use strict";
// Opt-in live check of Codex plan limits: start the user's own `codex app-server`, ask it for the account's rate
// limits over stdio and stop it. Codex reads its own login, so this file opens no file and makes no model call.
const { spawn } = require("node:child_process");
const version = require("../package.json").version;

// account/rateLimits/read first shipped in rust-v0.48.0 (openai/codex pull 5302).
const MIN_VERSION = [0, 48, 0];
const KILL_GRACE_MS = 2000;

const text = value => typeof value === "string" && value ? value : null;
const finite = value => typeof value === "number" && Number.isFinite(value) ? value : null;
// Same window names as ledger.cjs, so a live reading lines up with one from the rollout logs.
const windowName = minutes => minutes === 300 ? "5 hour" : minutes === 10080 || minutes == null ? "weekly" : `${minutes / 60} hour`;

// The initialize answer's userAgent starts "<client name>/<codex version> (". Builds from source report 0.0.0.
function tooOld(userAgent) {
  const found = /\/(\d+)\.(\d+)\.(\d+)/.exec(text(userAgent) ?? "");
  if (!found) return false;
  const have = found.slice(1).map(Number);
  if (have.every(part => part === 0)) return false;
  const at = have.findIndex((part, index) => part !== MIN_VERSION[index]);
  return at >= 0 && have[at] < MIN_VERSION[at];
}

// A Codex without the method answers -32601, or -32600 with serde's "unknown variant" text.
const unknownMethod = error => error?.code === -32601 || /unknown variant/i.test(error?.message ?? "");
const failure = error => ({ error: "codex-error", message: (text(error?.message) ?? "Codex did not answer").slice(0, 200) });

// Banked resets: how many are available, and each available one's type and expiry (null never expires). Ids, titles,
// descriptions and grant times stay behind. credits is null when Codex gives only the count.
function resetCredits(summary) {
  const count = finite(summary?.availableCount);
  if (count === null || count < 0) return null;
  const credits = Array.isArray(summary.credits) ? summary.credits.filter(credit => credit?.status === "available").map(credit => ({
    type: text(credit.resetType), expiresAt: finite(credit.expiresAt) === null ? null : new Date(credit.expiresAt * 1000).toISOString() })) : null;
  return { count, credits };
}

function reading(limits, read) {
  const snapshot = limits?.rateLimits ?? {};
  const account = read?.account?.type === "chatgpt" ? read.account : {};
  const credits = snapshot.credits;
  return {
    origin: "codex-check",
    observedAt: new Date().toISOString(),
    windows: [snapshot.primary, snapshot.secondary].filter(window => window && typeof window === "object").map(window => ({
      name: windowName(finite(window.windowDurationMins)), usedPercent: finite(window.usedPercent),
      resetsAt: finite(window.resetsAt) === null ? null : new Date(window.resetsAt * 1000).toISOString(),
      windowMinutes: finite(window.windowDurationMins) })),
    planType: text(snapshot.planType) ?? text(account.planType),
    credits: credits && typeof credits === "object"
      ? { hasCredits: credits.hasCredits === true, unlimited: credits.unlimited === true, balance: text(credits.balance) } : null,
    resetCredits: resetCredits(limits?.rateLimitResetCredits),
    account: { id: text(limits?.accountId), email: text(account.email), workspace: text(account.workspaceName) },
  };
}

// Resolves with a reading or { error } and never rejects. The child is told to stop before it resolves.
// The child gets the app environment minus the admin key the person set for the OpenAI report, which Codex never needs.
function childEnv(codexHome) {
  const env = { ...process.env, ...(codexHome && { CODEX_HOME: codexHome }) };
  delete env.OPENAI_ADMIN_KEY;
  return env;
}

function checkCodex({ codexPath = "codex", codexHome, timeoutMs = 10000, signal } = {}) {
  return new Promise(resolve => {
    if (signal?.aborted) return resolve({ error: "aborted" });
    let child;
    try {
      // CODEX_INTERNAL_ORIGINATOR_OVERRIDE stays unset so the startup model refresh caches the plain CLI's list.
      child = spawn(codexPath, ["app-server"], {
        env: childEnv(codexHome),
        stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    } catch (error) {
      return resolve(error?.code === "ENOENT" ? { error: "codex-missing" } : failure(error));
    }
    const pending = new Map();
    let done = false, nextId = 0, buffer = "";
    const finish = value => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill();
      // SIGTERM lets Codex finish any write of its own files. A child that ignores it is killed outright.
      const hard = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
      hard.unref();
      child.once("exit", () => clearTimeout(hard));
      resolve(value);
    };
    const timer = setTimeout(() => finish({ error: "timeout" }), timeoutMs);
    // Quitting the app stops a check in flight, so no Codex child outlives the app.
    signal?.addEventListener("abort", () => finish({ error: "aborted" }), { once: true });
    child.on("error", error => finish(error?.code === "ENOENT" ? { error: "codex-missing" } : failure(error)));
    child.on("exit", () => finish(failure({ message: "Codex stopped before it answered" })));
    // Writing to a child that already died raises EPIPE here. The exit handler reports that case.
    child.stdin.on("error", () => {});
    // Codex's stdio transport is one JSON message per line with no "jsonrpc" field.
    const send = message => child.stdin.write(JSON.stringify(message) + "\n");
    const request = (method, params) => new Promise((answer, fail) => {
      const id = ++nextId;
      pending.set(id, { answer, fail });
      send(params === undefined ? { id, method } : { id, method, params });
    });
    child.stdout.setEncoding("utf8").on("data", chunk => {
      buffer += chunk;
      for (let end; (end = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(end + 1)) {
        let message;
        try { message = JSON.parse(buffer.slice(0, end)); } catch { continue; }
        // Notifications and requests from Codex carry a method and are not answers to ours.
        if (!message || typeof message !== "object" || "method" in message || !pending.has(message.id)) continue;
        const { answer, fail } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) fail(message.error); else answer(message.result);
      }
    });
    (async () => {
      const server = await request("initialize", { clientInfo: { name: "usage-harbor", title: "Usage Harbor", version } });
      if (tooOld(server?.userAgent)) return { error: "codex-too-old" };
      send({ method: "initialized" });
      let limits;
      try { limits = await request("account/rateLimits/read"); }
      catch (error) { return unknownMethod(error) ? { error: "codex-too-old" } : failure(error); }
      // Builds that predate account/read still give the windows, so its failure only blanks the account fields.
      const read = await request("account/read", { refreshToken: false }).catch(() => null);
      return reading(limits, read);
    })().then(finish, error => finish(failure(error)));
  });
}

module.exports = { checkCodex, childEnv };
