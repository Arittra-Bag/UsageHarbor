"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { mkdtempSync, rmSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");
const { setTimeout: sleep } = require("node:timers/promises");

const localURL = "http://127.0.0.1:8766/v1/models";
const probe = () => fetch(localURL, { signal: AbortSignal.timeout(800) }).then(response => response.status);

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
  const profile = mkdtempSync(join(tmpdir(), "harbor-package-test-"));
  const args = ["--user-data-dir=" + profile];
  const cmd = process.platform === "linux" ? "xvfb-run" : executable;
  const child = spawn(cmd, process.platform === "linux" ? ["-a", executable, ...args] : args,
    { stdio: "ignore", windowsHide: true, detached: process.platform === "linux" });
  let launchError;
  child.on("error", error => { launchError = error; });
  const closed = new Promise(resolve => child.once("close", resolve));
  try {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (launchError) throw launchError;
      if (child.exitCode !== null || child.signalCode !== null) throw new Error("Installed desktop process exited early.");
      if (await probe().catch(() => null) === 401) {
        console.log("Installed Usage Harbor started and enforced loopback authentication.");
        return;
      }
      await sleep(200);
    }
    throw new Error("The installed desktop app did not start its local relay.");
  } finally {
    if (process.platform === "linux" && child.pid && groupAlive(child.pid)) {
      await stopGroup(child.pid);
    } else if (child.pid && child.exitCode === null && child.signalCode === null) {
      child.kill();
      await Promise.race([closed, sleep(3000)]);
    }
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
