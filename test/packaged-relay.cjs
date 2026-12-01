"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { execFileSync, spawn } = require("node:child_process");
const { mkdirSync, mkdtempSync, rmSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");
const { setTimeout: sleep } = require("node:timers/promises");

const localURL = "http://127.0.0.1:8766/v1/models";
const fixtureName = "Previous version upgrade fixture";
const fixtureToken = "uh_" + "a".repeat(43);
const probe = (headers) => fetch(localURL, { headers, signal: AbortSignal.timeout(800) })
  .then(response => response.status);
const answer = (headers) => fetch(localURL, { headers, signal: AbortSignal.timeout(800) })
  .then(async response => ({ status: response.status, body: await response.json() }));

function verifyProfile(profile, mode) {
  const db = new DatabaseSync(join(profile, "usage.sqlite"), { readOnly: mode === "upgrade" });
  try {
    if (mode === "previous") {
      db.prepare("INSERT INTO clients(name,digest) VALUES(?,?)")
        .run(fixtureName, createHash("sha256").update(fixtureToken).digest("hex"));
      db.prepare(`INSERT INTO calls(at,client,endpoint,model,status,milliseconds,input,output)
        VALUES(?,?,'/v1/responses','fixture',200,10,100,25)`).run(new Date().toISOString(), fixtureName);
    } else {
      const row = db.prepare("SELECT input, source, provider FROM calls WHERE client = ?").get(fixtureName);
      assert.deepEqual({ ...row }, { input: 100, source: "relay", provider: "openai" });
      assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'prices'").get());
    }
  } finally {
    db.close();
  }
}

function hasLinuxWindowIcon() {
  const windows = execFileSync("xwininfo", ["-root", "-tree"], { encoding: "utf8" });
  const id = windows.match(/(0x[0-9a-f]+) "Usage Harbor":/i)?.[1];
  if (!id) return false;
  const property = execFileSync("xprop", ["-id", id, "-notype", "-f", "_NET_WM_ICON", "32c", "_NET_WM_ICON"], { encoding: "utf8" });
  const pixels = property.split("=")[1]?.match(/\d+/g)?.map(Number) ?? [];
  for (let offset = 0; offset + 2 < pixels.length;) {
    const width = pixels[offset++];
    const height = pixels[offset++];
    if (width === 128 && height === 128
        && pixels[offset + 36 * 128 + 90] === 0xfff2541b
        && pixels[offset + 25 * 128 + 64] === 0xff0e1726) return true;
    offset += width * height;
  }
  return false;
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
  // Only the previous release used the OS key store. The flags keep its CI runs free of prompts.
  if (process.platform === "darwin") args.push("--use-mock-keychain");
  if (process.platform === "linux") args.push("--password-store=basic");
  const verifyWindowIcon = process.platform === "linux" && process.env.HARBOR_VERIFY_WINDOW_ICON === "1";
  const needsDisplay = process.platform === "linux" && !verifyWindowIcon;
  const cmd = needsDisplay ? "xvfb-run" : executable;
  const child = spawn(cmd, needsDisplay ? ["-a", executable, ...args] : args,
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
          // 1.0.4 forwards each tool's own key, so an old local token gets a 401 that says what to change.
          const retired = await answer({ Authorization: "Bearer " + fixtureToken });
          assert.equal(retired.status, 401);
          assert.match(retired.body.error.message, /own (OpenAI )?(API )?key/i);
        }
        if (verifyWindowIcon && !hasLinuxWindowIcon()) {
          await sleep(200);
          continue;
        }
        if (verifyWindowIcon) console.log("Verified the Usage Harbor icon on the running Ubuntu window.");
        ready = true;
        break;
      }
      await sleep(200);
    }
    assert.ok(ready, verifyWindowIcon
      ? "The installed Ubuntu app did not start with the Usage Harbor window icon."
      : "The installed desktop app did not start its local relay.");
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
    ? "Installed upgrade kept the previous ledger and explained the retired local token."
    : "Installed Usage Harbor started and asked for credentials on its loopback relay.");
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
