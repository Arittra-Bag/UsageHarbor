"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { tmpdir } = require("node:os");
const { resumeCommand, crossesBoundary, copySession, latestSession } = require("../desktop/switch.cjs");

const posix = { skip: process.platform === "win32" && "POSIX shell" };
const ID = "0b9f6c1e-5d2a-4c3b-9e8f-1a2b3c4d5e6f";
const PROJECT = join("projects", "-Users-me-app");
const ROLLOUT = join("sessions", "2026", "11", "30", `rollout-2026-11-30T10-00-00-${ID}.jsonl`);
const claudeLines = (id = ID) => `{"type":"summary","summary":"fixture"}\n{"type":"user","sessionId":"${id}","message":{"content":"hi"}}\n`;
const codexLines = (id = ID) => `{"type":"session_meta","payload":{"id":"${id}","cwd":"/tmp"}}\n{"type":"turn_context","payload":{}}\n`;

function homes(t) {
  const root = mkdtempSync(join(tmpdir(), "harbor switch "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dirs = { from: join(root, "home a"), to: join(root, "home b"), outside: join(root, "outside") };
  for (const dir of Object.values(dirs)) mkdirSync(dir);
  return { root, ...dirs };
}

function put(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

// Every file under dir, relative to it, so a test sees exactly what was written.
const files = dir => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => join(e.parentPath, e.name).slice(dir.length + 1)).sort();

test("resumeCommand quotes the folder so a POSIX shell passes it through unchanged", posix, t => {
  const { root } = homes(t);
  const bin = join(root, "bin");
  mkdirSync(bin);
  for (const [name, env] of [["claude", "CLAUDE_CONFIG_DIR"], ["codex", "CODEX_HOME"]]) {
    writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "$${env}" "$@"\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const targetDir = `${root}/it's $HOME \`id\` "x"; echo broke`;
  const run = cmd => execFileSync("sh", ["-c", cmd], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin` } });
  const claude = resumeCommand({ tool: "claude", targetDir, sessionId: ID, shell: "posix" });
  assert.match(claude, /^CLAUDE_CONFIG_DIR='.*' claude --resume 0b9f6c1e-5d2a-4c3b-9e8f-1a2b3c4d5e6f$/);
  assert.equal(run(claude), `${targetDir}\n--resume\n${ID}\n`);
  const codex = resumeCommand({ tool: "codex", targetDir, sessionId: ID, shell: "posix" });
  assert.match(codex, /^CODEX_HOME='.*' codex resume 0b9f6c1e/);
  assert.equal(run(codex), `${targetDir}\nresume\n${ID}\n`);
});

test("resumeCommand writes the PowerShell form with doubled quotes, set for the one command only", () => {
  assert.equal(resumeCommand({ tool: "claude", targetDir: "C:\\Users\\o'brien\\.claude-work", sessionId: "abc_123", shell: "powershell" }),
    "& { $old = $env:CLAUDE_CONFIG_DIR; try { $env:CLAUDE_CONFIG_DIR = 'C:\\Users\\o''brien\\.claude-work'; claude --resume abc_123 } finally { $env:CLAUDE_CONFIG_DIR = $old } }");
  assert.equal(resumeCommand({ tool: "codex", targetDir: "C:\\a\u2019b $x", sessionId: "abc", shell: "powershell" }),
    "& { $old = $env:CODEX_HOME; try { $env:CODEX_HOME = 'C:\\a\u2019\u2019b $x'; codex resume abc } finally { $env:CODEX_HOME = $old } }");
});

test("resumeCommand refuses an id that is not plain, an unknown tool or shell, and an empty folder", () => {
  for (const sessionId of ["../x", "..", "a/b", "a\\b", "--help", "-x", "a b", "a;rm -rf ~", "$(id)", "a\nb", "", "x".repeat(129), 42, undefined]) {
    assert.throws(() => resumeCommand({ tool: "claude", targetDir: "/x", sessionId, shell: "posix" }), /session id/, String(sessionId));
  }
  assert.throws(() => resumeCommand({ tool: "toString", targetDir: "/x", sessionId: "abc", shell: "posix" }), /Unknown tool/);
  assert.throws(() => resumeCommand({ tool: "claude", targetDir: "/x", sessionId: "abc", shell: "cmd" }), /Unknown shell/);
  assert.throws(() => resumeCommand({ tool: "claude", targetDir: "", sessionId: "abc", shell: "posix" }), /target folder/);
});

test("crossesBoundary is true across organizations, across personal and work, and when an id is missing", () => {
  assert.equal(crossesBoundary({ orgId: "o1", orgType: "claude_team" }, { orgId: "o1", orgType: "claude_team" }), false);
  assert.equal(crossesBoundary({ orgId: "w1", orgType: "plus" }, { orgId: "w1", orgType: "plus" }), false);
  assert.equal(crossesBoundary({ orgId: "o1", orgType: "claude_team" }, { orgId: "o2", orgType: "claude_team" }), true);
  assert.equal(crossesBoundary({ orgId: "o1", orgType: "claude_max" }, { orgId: "o1", orgType: "claude_enterprise" }), true);
  assert.equal(crossesBoundary({ orgId: "w1", orgType: "pro" }, { orgId: "w1", orgType: "business" }), true);
  assert.equal(crossesBoundary({ orgId: "o1", orgType: "claude_max" }, { orgId: null, orgType: "claude_max" }), true);
  assert.equal(crossesBoundary(null, { orgId: "o1" }), true);
});

test("copySession copies one Claude transcript to the same project key and nothing else", t => {
  const { from, to } = homes(t);
  put(join(from, PROJECT, `${ID}.jsonl`), claudeLines());
  put(join(from, PROJECT, "other.jsonl"), claudeLines("other"));
  put(join(from, PROJECT, ID, "subagents", "agent-1.jsonl"), claudeLines());
  put(join(from, ".claude.json"), "{}");
  const result = copySession({ tool: "claude", fromDir: from, toDir: to, sessionId: ID });
  assert.deepEqual(result, { copied: join(realpathSync(to), PROJECT, `${ID}.jsonl`) });
  assert.deepEqual(files(to), [join(PROJECT, `${ID}.jsonl`)]);
  assert.equal(readFileSync(result.copied, "utf8"), claudeLines());
  assert.equal(readFileSync(join(from, PROJECT, `${ID}.jsonl`), "utf8"), claudeLines());
});

test("copySession copies one Codex rollout to the same dated folder", t => {
  const { from, to } = homes(t);
  put(join(from, ROLLOUT), codexLines());
  put(join(from, "sessions", "2026", "11", "30", "rollout-2026-11-30T11-00-00-other.jsonl"), codexLines("other"));
  put(join(from, "auth.json"), "{}");
  const result = copySession({ tool: "codex", fromDir: from, toDir: to, sessionId: ID });
  assert.deepEqual(result, { copied: join(realpathSync(to), ROLLOUT) });
  assert.deepEqual(files(to), [ROLLOUT]);
  assert.equal(readFileSync(result.copied, "utf8"), codexLines());
});

test("copySession stops at the session line of a transcript too large to read whole", posix, t => {
  const { from, to } = homes(t);
  const file = join(from, PROJECT, `${ID}.jsonl`);
  put(file, claudeLines());
  // A sparse 600 MB tail is past the longest string Node builds, so reading the file whole throws.
  truncateSync(file, 600 * 1024 * 1024);
  // A file already in the target stops the copy right after the session is found.
  put(join(to, PROJECT, `${ID}.jsonl`), "mine\n");
  const started = Date.now();
  assert.match(copySession({ tool: "claude", fromDir: from, toDir: to, sessionId: ID }).error, /already has a file/);
  assert.ok(Date.now() - started < 2000);
});

test("copySession refuses to overwrite a file already in the target", t => {
  const { from, to } = homes(t);
  put(join(from, PROJECT, `${ID}.jsonl`), claudeLines());
  put(join(to, PROJECT, `${ID}.jsonl`), "mine\n");
  assert.match(copySession({ tool: "claude", fromDir: from, toDir: to, sessionId: ID }).error, /already has a file/);
  assert.equal(readFileSync(join(to, PROJECT, `${ID}.jsonl`), "utf8"), "mine\n");
  assert.match(copySession({ tool: "claude", fromDir: from, toDir: from, sessionId: ID }).error, /already has a file/);
});

test("copySession refuses a file that is not that session, a missing session and a bad tool", t => {
  const { from, to } = homes(t);
  put(join(from, PROJECT, `${ID}.jsonl`), claudeLines("someone-else"));
  put(join(from, ROLLOUT), codexLines("someone-else"));
  assert.match(copySession({ tool: "claude", fromDir: from, toDir: to, sessionId: ID }).error, /No claude session/);
  assert.match(copySession({ tool: "codex", fromDir: from, toDir: to, sessionId: ID }).error, /No codex session/);
  assert.match(copySession({ tool: "claude", fromDir: from, toDir: to, sessionId: "missing" }).error, /No claude session/);
  assert.match(copySession({ tool: "gemini", fromDir: from, toDir: to, sessionId: ID }).error, /Unknown tool/);
  assert.match(copySession({ tool: "claude", fromDir: join(from, "nope"), toDir: to, sessionId: ID }).error, /ENOENT/);
  assert.deepEqual(files(to), []);
});

test("copySession refuses path traversal in the session id", t => {
  const { root, from, to, outside } = homes(t);
  put(join(outside, "x.jsonl"), claudeLines("x"));
  put(join(from, "projects", "p", "x.jsonl"), claudeLines("x"));
  for (const sessionId of ["../../outside/x", "../x", "..", "x/../../x", "/etc/passwd", "..\\x"]) {
    assert.match(copySession({ tool: "claude", fromDir: from, toDir: to, sessionId }).error, /session id/, sessionId);
  }
  assert.deepEqual(files(to), []);
  assert.deepEqual(files(root).filter(f => !f.startsWith("home a")), [join("outside", "x.jsonl")]);
});

test("copySession never reads through a link out of fromDir", posix, t => {
  const { from, to, outside } = homes(t);
  put(join(outside, "secret.jsonl"), claudeLines());
  mkdirSync(join(from, PROJECT), { recursive: true });
  symlinkSync(join(outside, "secret.jsonl"), join(from, PROJECT, `${ID}.jsonl`));
  assert.match(copySession({ tool: "claude", fromDir: from, toDir: to, sessionId: ID }).error, /No claude session/);
  rmSync(join(from, "projects"), { recursive: true });
  put(join(outside, "p", `${ID}.jsonl`), claudeLines());
  symlinkSync(outside, join(from, "projects"), "junction");
  assert.match(copySession({ tool: "claude", fromDir: from, toDir: to, sessionId: ID }).error, /No claude session/);
  assert.deepEqual(files(to), []);
});

test("copySession never writes through a link out of toDir", t => {
  const { from, to, outside } = homes(t);
  put(join(from, PROJECT, `${ID}.jsonl`), claudeLines());
  symlinkSync(outside, join(to, "projects"), "junction");
  assert.match(copySession({ tool: "claude", fromDir: from, toDir: to, sessionId: ID }).error, /points outside/);
  assert.deepEqual(readdirSync(outside), []);
  assert.equal(existsSync(join(outside, "-Users-me-app")), false);
});

test("latestSession picks the newest session file of the folder by its own root, and nothing else", posix, t => {
  const { root, from, to, outside } = homes(t);
  const aged = (file, text, seconds) => { put(file, text); utimesSync(file, seconds, seconds); };
  assert.equal(latestSession({ tool: "claude", dir: from }), null);
  aged(join(from, PROJECT, `${ID}.jsonl`), claudeLines(), 1000);
  aged(join(from, "projects", "-Users-me-other", "newer-one.jsonl"), claudeLines("newer-one"), 2000);
  // Not a session: a file outside projects, one in a deeper folder, a name that is no plain id, and a link out.
  aged(join(from, "history.jsonl"), "", 9000);
  aged(join(from, PROJECT, ID, "subagents", "agent-a.jsonl"), "", 9000);
  aged(join(from, PROJECT, "a b.jsonl"), "", 9000);
  aged(join(outside, "linked.jsonl"), claudeLines("linked"), 9000);
  symlinkSync(join(outside, "linked.jsonl"), join(from, PROJECT, "linked.jsonl"));
  // Another folder's newer session never counts for this one.
  aged(join(to, PROJECT, "elsewhere.jsonl"), claudeLines("elsewhere"), 9000);
  assert.deepEqual(latestSession({ tool: "claude", dir: from }), { id: "newer-one", at: new Date(2000000).toISOString() });
  // Codex names the session in its rollout file, with or without a second id after it.
  const day = join(to, "sessions", "2026", "11", "30");
  aged(join(day, `rollout-2026-11-30T10-00-00-${ID}.jsonl`), codexLines(), 3000);
  aged(join(day, "rollout-2026-11-30T11-00-00-11111111-2222-4333-8444-555555555555_0b9f.jsonl"), codexLines("x"), 4000);
  aged(join(day, "rollout-2026-11-30T12-00-00-not-an-id.jsonl"), "", 9000);
  assert.deepEqual(latestSession({ tool: "codex", dir: to }), { id: "11111111-2222-4333-8444-555555555555", at: new Date(4000000).toISOString() });
  assert.equal(latestSession({ tool: "codex", dir: join(root, "missing") }), null);
  assert.throws(() => latestSession({ tool: "toString", dir: from }), /Unknown tool/);
});
