"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { spawn } = require("node:child_process");
const { mkdirSync, mkdtempSync, rmSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");
const { setTimeout: sleep } = require("node:timers/promises");

const localURL = "http://127.0.0.1:8766/v1/models";
const fixtureName = "Previous version upgrade fixture";
const fixtureToken = "uh_" + "a".repeat(43);
const probe = (headers) => fetch(localURL, { headers, signal: AbortSignal.timeout(800) })
  .then(response => response.status);

function verifyProfile(profile, mode) {
  const db = new DatabaseSync(join(profile, "usage.sqlite"), { readOnly: mode === "upgrade" });
  try {
    if (mode === "previous") {
      db.prepare("INSERT INTO clients(name,digest) VALUES(?,?)")
        .run(fixtureName, createHash("sha256").update(fixtureToken).digest("hex"));
      db.prepare(`INSERT INTO calls(at,client,endpoint,model,status,milliseconds,input,output)
        VALUES(?,?,'/v1/responses','fixture',200,10,100,25)`).run(new Date().toISOString(), fixtureName);
    } else {
      assert.equal(db.prepare("SELECT input FROM calls WHERE client = ?").get(fixtureName)?.input, 100);
      assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'prices'").get());
    }
  } finally {
    db.close();
  }
}

function groupAlive(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Electron helpers share the process group and can outlive xvfb-run, still writing to the profile.
async function stopGroup(pid) {
  process.kill(-pid);
  for (let i = 0; i < 50 && groupAlive(pid); i++) await sleep(100);
  if (!groupAlive(pid)) return;
  process.kill(-pid, "SIGKILL");
  for (let i = 0; i < 20 && groupAlive(pid); i++) await sleep(100);
}

async function main() {
  assert.ok(process.argv[2], "Supply the installed desktop executable.");
  const executable = resolve(process.argv[2]);
  await assert.rejects(probe, "The loopback port should be free before the app starts.");
  const [mode, savedProfile] = process.argv.slice(3);
  assert.ok(!mode || (["previous", "upgrade"].includes(mode) && savedProfile), "Supply previous or upgrade and a test profile.");
  const profile = mode ? resolve(savedProfile) : mkdtempSync(join(tmpdir(), "harbor-package-test-"));
  if (mode === "previous") mkdirSync(profile);
  const args = ["--user-data-dir=" + profile];
  // The relay checks storage availability after token authentication.
  if (process.platform === "darwin") args.push("--use-mock-keychain");
  if (process.platform === "linux") args.push("--password-store=basic");
  const cmd = process.platform === "linux" ? "xvfb-run" : executable;
  const child = spawn(cmd, process.platform === "linux" ? ["-a", executable, ...args] : args,
    { stdio: "ignore", windowsHide: true, detached: process.platform === "linux" });
  let launchError;
  child.on("error", error => { launchError = error; });
  const closed = new Promise(resolve => child.once("close", resolve));
  try {
    const deadline = Date.now() + 20000;
    let ready = false;
    while (Date.now() < deadline) {
      if (launchError) throw launchError;
      if (child.exitCode !== null || child.signalCode !== null) throw new Error("Installed desktop process exited early.");
      if (await probe().catch(() => null) === 401) {
        if (mode === "upgrade") {
          assert.equal(await probe({ Authorization: "Bearer " + fixtureToken }), 503,
            "The retained client token should authenticate without a configured upstream key.");
        }
        ready = true;
        break;
      }
      await sleep(200);
    }
    assert.ok(ready, "The installed desktop app did not start its local relay.");
  } finally {
    if (process.platform === "linux" && child.pid && groupAlive(child.pid)) {
      await stopGroup(child.pid);
    } else if (child.pid && child.exitCode === null && child.signalCode === null) {
      child.kill();
      await Promise.race([closed, sleep(3000)]);
    }
    if (!mode) rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  if (mode) verifyProfile(profile, mode);
  console.log(mode === "upgrade"
    ? "Installed upgrade retained the previous ledger and local client token."
    : "Installed Usage Harbor started and enforced loopback authentication.");
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
