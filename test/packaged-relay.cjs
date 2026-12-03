"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { execFileSync, spawn } = require("node:child_process");
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { dirname, join, resolve } = require("node:path");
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

// One Claude Code call and one Codex call, in the shapes test/importers.test.cjs uses.
function writeFixtureLogs(home) {
  const at = new Date().toISOString();
  const write = (file, lines) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, lines.map(line => JSON.stringify(line) + "\n").join(""));
  };
  write(join(home, ".claude", "projects", "fixture-project", "session.jsonl"), [{ type: "assistant", timestamp: at,
    sessionId: "fixture-session", cwd: "/fixture/projects/harbor", requestId: "req_fixture", message: { id: "msg_fixture1",
      model: "fixture-claude", role: "assistant", content: [], usage: { input_tokens: 10, cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0, output_tokens: 7 } } }]);
  write(join(home, ".codex", "sessions", "2026", "11", "30", "rollout-fixture.jsonl"), [
    { timestamp: at, type: "session_meta", payload: { id: "fixture-thread", cwd: "/fixture/work/codex-app", model_provider: "openai" } },
    { timestamp: at, type: "turn_context", payload: { cwd: "/fixture/work/codex-app", model: "fixture-gpt" } },
    { timestamp: at, type: "token_usage_record", payload: { response_id: "resp_fixture1", usage: { input_tokens: 1000,
      cached_input_tokens: 600, cache_write_input_tokens: 0, output_tokens: 50, reasoning_output_tokens: 0, total_tokens: 1050 } } },
  ]);
}

// The ledger is read while the app runs. Until the first batch lands it may not exist yet.
function importedSources(profile) {
  try {
    const db = new DatabaseSync(join(profile, "usage.sqlite"), { readOnly: true });
    try {
      return db.prepare("SELECT DISTINCT source FROM calls").all().map(row => row.source);
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

function hasLinuxWindowIcon() {
  const windows = execFileSync("/usr/bin/xwininfo", ["-root", "-tree"], { encoding: "utf8" });
  const id = windows.match(/(0x[0-9a-f]+) "Usage Harbor":/i)?.[1];
  if (!id) return false;
  const property = execFileSync("/usr/bin/xprop", ["-id", id, "-notype", "-f", "_NET_WM_ICON", "32c", "_NET_WM_ICON"], { encoding: "utf8" });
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
  // Only the app the installer jobs put in place is ever started, never a path taken as given.
  const temp = process.env.RUNNER_TEMP ?? tmpdir();
  const executable = ["/usr/bin/usage-harbor", join(temp, "Usage Harbor.app", "Contents", "MacOS", "Usage Harbor"), join(temp, "Usage Harbor", "Usage Harbor.exe")]
    .find((file) => file === resolve(process.argv[2]));
  assert.ok(executable, "Supply the installed Usage Harbor executable.");
  await assert.rejects(probe, "The loopback port should be free before the app starts.");
  const [mode, savedProfile] = process.argv.slice(3);
  assert.ok(!mode || (["previous", "upgrade"].includes(mode) && savedProfile), "Supply previous or upgrade and a test profile.");
  const profile = mode ? resolve(savedProfile) : mkdtempSync(join(tmpdir(), "harbor-package-test-"));
  if (mode === "previous") mkdirSync(profile);
  const env = { ...process.env };
  if (!mode) {
    const home = join(profile, "fixture-home");
    writeFixtureLogs(home);
    // The import reads only the fixture home, never the runner's or developer's own tool folders.
    Object.assign(env, { USAGE_HARBOR_SCAN_HOME: home, APPDATA: home, LOCALAPPDATA: home,
      XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share") });
    // shortcut: these are the folder variables the importers read today, extend it when an importer adds one.
    for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "AMP_DATA_DIR", "CRUSH_GLOBAL_DATA", "FACTORY_DIR", "FREEBUFF_CONFIG_DIR",
      "FX_HOME", "GEMINI_CLI_HOME", "GOOSE_PATH_ROOT", "GROK_HOME", "HERMES_HOME", "KIMI_SHARE_DIR", "MUX_ROOT", "OPENCODE_DB",
      "VIBE_HOME", "OPENAI_ADMIN_KEY"]) delete env[name];
  }
  const args = ["--user-data-dir=" + profile];
  // Only the previous release used the OS key store. The flags keep its CI runs free of prompts.
  if (process.platform === "darwin") args.push("--use-mock-keychain");
  if (process.platform === "linux") args.push("--password-store=basic");
  const verifyWindowIcon = process.platform === "linux" && process.env.HARBOR_VERIFY_WINDOW_ICON === "1";
  const needsDisplay = process.platform === "linux" && !verifyWindowIcon;
  const cmd = needsDisplay ? "/usr/bin/xvfb-run" : executable;
  const child = spawn(cmd, needsDisplay ? ["-a", executable, ...args] : args,
    { env, stdio: "ignore", windowsHide: true, detached: process.platform === "linux" });
  let launchError;
  child.on("error", error => { launchError = error; });
  const closed = new Promise(resolve => child.once("close", resolve));
  try {
    // A packaged import can take a while on a cold runner, so the default run waits longer than the relay alone needs.
    const deadline = Date.now() + (mode ? 20000 : 60000);
    let ready = false;
    let waiting = "The installed desktop app did not start its local relay.";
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
          waiting = "The installed Ubuntu app did not start with the Usage Harbor window icon.";
          await sleep(200);
          continue;
        }
        const expected = ["claude-code", "codex"];
        const imported = mode ? expected : importedSources(profile);
        const missing = expected.filter(source => !imported.includes(source));
        if (missing.length) {
          waiting = `The installed app imported no rows from the ${missing.join(" and ")} fixture logs. `
            + "The import worker probably failed to load in the packaged build.";
          await sleep(200);
          continue;
        }
        if (verifyWindowIcon) console.log("Verified the Usage Harbor icon on the running Ubuntu window.");
        ready = true;
        break;
      }
      await sleep(200);
    }
    assert.ok(ready, waiting);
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
    : "Installed Usage Harbor started, asked for credentials on its loopback relay and imported Claude Code and Codex logs.");
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
