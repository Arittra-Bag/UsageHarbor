"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } = require("node:fs");
const { dirname, join, resolve } = require("node:path");
const { tmpdir } = require("node:os");
const { resumeCommand, crossesBoundary, copySession, latestSession, noteCopy } = require("../desktop/switch.cjs");

const posix = { skip: process.platform === "win32" && "POSIX shell" };
const ID = "0b9f6c1e-5d2a-4c3b-9e8f-1a2b3c4d5e6f";
const PROJECT = join("projects", "-Users-me-app");
const ROLLOUT = join("sessions", "2026", "11", "30", `rollout-2026-11-30T10-00-00-${ID}.jsonl`);
const claudeLines = (id = ID) => `{"type":"summary","summary":"fixture"}\n{"type":"user","sessionId":"${id}","message":{"content":"hi"}}\n`;
const codexLines = (id = ID) => `{"type":"session_meta","payload":{"id":"${id}","cwd":"/tmp"}}\n{"type":"turn_context","payload":{}}\n`;
// Gemini CLI: tmp/<project short name>/chats/session-<time>-<first 8 of id>.jsonl, a header line first, and a
// .project_root file in the short name's folder that holds the project's path.
const CHAT = `session-2026-11-30T10-00-${ID.slice(0, 8)}.jsonl`;
const APP = join("tmp", "app");
const geminiLines = (id = ID, kind = "main") => `{"sessionId":"${id}","projectHash":"h","startTime":"2026-11-30T10:00:00.000Z","kind":"${kind}"}\n{"id":"m1","type":"user","content":"hi"}\n`;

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
  for (const [name, env] of [["claude", "CLAUDE_CONFIG_DIR"], ["codex", "CODEX_HOME"], ["gemini", "GEMINI_CLI_HOME"]]) {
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
  // GEMINI_CLI_HOME names the folder that holds .gemini, so the command sets it to the parent of the data folder.
  const gemini = resumeCommand({ tool: "gemini", targetDir: join(targetDir, ".gemini"), sessionId: ID, shell: "posix" });
  assert.match(gemini, /^GEMINI_CLI_HOME='.*' gemini --resume 0b9f6c1e/);
  assert.equal(run(gemini), `${targetDir}\n--resume\n${ID}\n`);
});

test("resumeCommand writes the PowerShell form with doubled quotes, set for the one command only", () => {
  assert.equal(resumeCommand({ tool: "claude", targetDir: "C:\\Users\\o'brien\\.claude-work", sessionId: "abc_123", shell: "powershell" }),
    "& { $old = $env:CLAUDE_CONFIG_DIR; try { $env:CLAUDE_CONFIG_DIR = 'C:\\Users\\o''brien\\.claude-work'; claude --resume abc_123 } finally { $env:CLAUDE_CONFIG_DIR = $old } }");
  assert.equal(resumeCommand({ tool: "codex", targetDir: "C:\\a\u2019b $x", sessionId: "abc", shell: "powershell" }),
    "& { $old = $env:CODEX_HOME; try { $env:CODEX_HOME = 'C:\\a\u2019\u2019b $x'; codex resume abc } finally { $env:CODEX_HOME = $old } }");
  // The variable names the parent of .gemini, in this system's own path form.
  const outer = join("/Users/o'brien/.gemini-work");
  assert.equal(resumeCommand({ tool: "gemini", targetDir: join(outer, ".gemini"), sessionId: "abc", shell: "powershell" }),
    `& { $old = $env:GEMINI_CLI_HOME; try { $env:GEMINI_CLI_HOME = '${outer.replace("'", "''")}'; gemini --resume abc } finally { $env:GEMINI_CLI_HOME = $old } }`);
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
  assert.deepEqual(result, { copied: join(realpathSync(to), ROLLOUT), bytes: [0, Buffer.byteLength(codexLines())] });
  assert.deepEqual(files(to), [ROLLOUT]);
  assert.equal(readFileSync(result.copied, "utf8"), codexLines());
  // The noted ranges add up per file, and a file that is gone, or a damaged entry list, is dropped.
  const noted = noteCopy({ [join(to, "gone.jsonl")]: [[0, 9]] }, result);
  assert.deepEqual(noteCopy(noted, { copied: result.copied, bytes: [130, 200] }), { [result.copied]: [result.bytes, [130, 200]] });
  assert.deepEqual(noteCopy("bad", result), { [result.copied]: [result.bytes] });
});

test("copySession stops at the session line of a transcript too large to read whole", posix, t => {
  const { from, to } = homes(t);
  const file = join(from, PROJECT, `${ID}.jsonl`);
  put(file, claudeLines());
  // A sparse 600 MB tail is past the longest string Node builds, so reading the file whole throws.
  truncateSync(file, 600 * 1024 * 1024);
  // A different file already in the target stops the copy after its first bytes are compared.
  put(join(to, PROJECT, `${ID}.jsonl`), "mine\n");
  const started = Date.now();
  assert.match(copySession({ tool: "claude", fromDir: from, toDir: to, sessionId: ID }).error, /different copy/);
  assert.ok(Date.now() - started < 2000);
});

test("copySession refuses to overwrite a different file already in the target", t => {
  const { from, to } = homes(t);
  put(join(from, PROJECT, `${ID}.jsonl`), claudeLines());
  put(join(to, PROJECT, `${ID}.jsonl`), "mine\n");
  assert.match(copySession({ tool: "claude", fromDir: from, toDir: to, sessionId: ID }).error, /different copy/);
  assert.equal(readFileSync(join(to, PROJECT, `${ID}.jsonl`), "utf8"), "mine\n");
  const self = copySession({ tool: "claude", fromDir: from, toDir: from, sessionId: ID });
  assert.deepEqual(self, { copied: join(realpathSync(from), PROJECT, `${ID}.jsonl`), same: true });
});

test("copySession brings an older copy up to date on the way back and refuses two copies that both moved on", t => {
  const { from: a, to: b } = homes(t);
  const inA = join(a, PROJECT, `${ID}.jsonl`), inB = join(b, PROJECT, `${ID}.jsonl`);
  put(inA, claudeLines());
  assert.deepEqual(copySession({ tool: "claude", fromDir: a, toDir: b, sessionId: ID }), { copied: join(realpathSync(b), PROJECT, `${ID}.jsonl`) });
  // More turns in B, then back to A: A's old copy gets only the turns added since.
  const more = `{"type":"assistant","sessionId":"${ID}","message":{"content":"done in b"}}\n`;
  writeFileSync(inB, claudeLines() + more);
  assert.deepEqual(copySession({ tool: "claude", fromDir: b, toDir: a, sessionId: ID }), { copied: join(realpathSync(a), PROJECT, `${ID}.jsonl`), updated: true });
  assert.equal(readFileSync(inA, "utf8"), claudeLines() + more);
  assert.equal(copySession({ tool: "claude", fromDir: b, toDir: a, sessionId: ID }).same, true);
  // Both copies moved on: neither is changed.
  writeFileSync(inA, claudeLines() + more + "a\n");
  writeFileSync(inB, claudeLines() + more + "b\n");
  assert.match(copySession({ tool: "claude", fromDir: b, toDir: a, sessionId: ID }).error, /different copy/);
  assert.equal(readFileSync(inA, "utf8"), claudeLines() + more + "a\n");
  // Codex appends to the same rollout when it resumes, so it comes back the same way.
  put(join(a, ROLLOUT), codexLines());
  copySession({ tool: "codex", fromDir: a, toDir: b, sessionId: ID });
  writeFileSync(join(b, ROLLOUT), codexLines() + "{}\n");
  assert.equal(copySession({ tool: "codex", fromDir: b, toDir: a, sessionId: ID }).updated, true);
  assert.equal(readFileSync(join(a, ROLLOUT), "utf8"), codexLines() + "{}\n");
});

test("copySession refuses a file that is not that session, a missing session and a bad tool", t => {
  const { from, to } = homes(t);
  put(join(from, PROJECT, `${ID}.jsonl`), claudeLines("someone-else"));
  put(join(from, ROLLOUT), codexLines("someone-else"));
  assert.match(copySession({ tool: "claude", fromDir: from, toDir: to, sessionId: ID }).error, /No claude session/);
  assert.match(copySession({ tool: "codex", fromDir: from, toDir: to, sessionId: ID }).error, /No codex session/);
  assert.match(copySession({ tool: "claude", fromDir: from, toDir: to, sessionId: "missing" }).error, /No claude session/);
  assert.match(copySession({ tool: "copilot", fromDir: from, toDir: to, sessionId: ID }).error, /Unknown tool/);
  assert.match(copySession({ tool: "claude", fromDir: join(from, "nope"), toDir: to, sessionId: ID }).error, /folder is gone/);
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

// Claude Code 2.1.339 moves a session to the background by starting a new session file that holds only a title and a
// name, and by adding a continued-in line to the old file, which keeps every message.
const CHILD = "7a1d0c2e-3b4f-4a5b-8c6d-9e0f1a2b3c4d";
const stubLines = (id = CHILD) => `{"type":"ai-title","aiTitle":"fixture","sessionId":"${id}"}\n{"type":"agent-name","agentName":"fixture","sessionId":"${id}"}\n`;
const parentLines = (child = CHILD) => claudeLines() + `{"type":"assistant","sessionId":"${ID}","message":{"content":"hello"}}\n{"type":"continued-in","timestamp":"2026-12-09T10:00:00.000Z","sessionId":"${ID}","continuedInSessionId":"${child}"}\n`;

test("latestSession passes over a Claude Code file with no message for the newest one that has one", t => {
  const { from } = homes(t);
  const aged = (file, text, seconds) => { put(file, text); utimesSync(file, seconds, seconds); };
  aged(join(from, PROJECT, `${ID}.jsonl`), claudeLines(), 1000);
  aged(join(from, PROJECT, "older.jsonl"), claudeLines("older"), 500);
  // Newer, but a file of titles and snapshots, an empty file and one of broken lines hold no conversation.
  aged(join(from, PROJECT, `${CHILD}.jsonl`), stubLines(), 3000);
  aged(join(from, PROJECT, "empty.jsonl"), "", 2900);
  aged(join(from, PROJECT, "broken.jsonl"), "{\n{\"type\":\"summary\"}\nnot json\n", 2800);
  assert.deepEqual(latestSession({ tool: "claude", dir: from }), { id: ID, at: new Date(1000000).toISOString() });
  // A message after other lines counts, and so does an assistant line before any user line.
  aged(join(from, PROJECT, "snapshots-first.jsonl"), `{"type":"file-history-snapshot"}\n{"type":"summary"}\n{"type":"assistant","sessionId":"x"}\n`, 2000);
  assert.equal(latestSession({ tool: "claude", dir: from }).id, "snapshots-first");
});

test("latestSession gives the parent of a Claude Code session moved to the background, and resume and copy follow it", t => {
  const { from, to } = homes(t);
  const aged = (file, text, seconds) => { put(file, text); utimesSync(file, seconds, seconds); };
  aged(join(from, PROJECT, `${ID}.jsonl`), parentLines(), 1000);
  aged(join(from, PROJECT, `${CHILD}.jsonl`), stubLines(), 1005);
  aged(join(from, "projects", "-Users-me-other", "unrelated.jsonl"), claudeLines("unrelated"), 400);
  const session = latestSession({ tool: "claude", dir: from });
  assert.deepEqual(session, { id: ID, at: new Date(1000000).toISOString() });
  // The command and the copy both name the parent, never the stub.
  assert.match(resumeCommand({ tool: "claude", targetDir: to, sessionId: session.id, shell: "posix" }), new RegExp(`claude --resume ${ID}$`));
  const result = copySession({ tool: "claude", fromDir: from, toDir: to, sessionId: session.id });
  assert.equal(result.copied, join(realpathSync(to), PROJECT, `${ID}.jsonl`));
  assert.equal(readFileSync(result.copied, "utf8"), parentLines());
  assert.deepEqual(files(to), [join(PROJECT, `${ID}.jsonl`)]);
  // A chain of stubs, one continuing another, still ends at the file with the conversation.
  aged(join(from, PROJECT, "11111111-2222-4333-8444-555555555555.jsonl"), stubLines("11111111-2222-4333-8444-555555555555"), 1010);
  assert.equal(latestSession({ tool: "claude", dir: from }).id, ID);
});

test("latestSession finds no Claude Code session in a folder that holds only stubs, and does not read a large file", posix, t => {
  const { from } = homes(t);
  assert.equal(latestSession({ tool: "claude", dir: from }), null);
  put(join(from, PROJECT, `${CHILD}.jsonl`), stubLines());
  put(join(from, PROJECT, "empty.jsonl"), "");
  assert.equal(latestSession({ tool: "claude", dir: from }), null);
  // A file past 1 MiB is no stub, so it is taken without being read, however large it is.
  const big = join(from, PROJECT, `${ID}.jsonl`);
  put(big, claudeLines());
  truncateSync(big, 600 * 1024 * 1024);
  utimesSync(big, 1000, 1000);
  const started = Date.now();
  assert.equal(latestSession({ tool: "claude", dir: from }).id, ID);
  assert.ok(Date.now() - started < 2000);
});

test("latestSession leaves Codex and Gemini CLI as they were: a file with no message is still a session", t => {
  const { from, to } = homes(t);
  put(join(from, ROLLOUT), `{"type":"session_meta","payload":{"id":"${ID}"}}\n`);
  assert.equal(latestSession({ tool: "codex", dir: from }).id, ID);
  put(join(to, APP, "chats", CHAT), `{"sessionId":"${ID}","kind":"main"}\n`);
  assert.equal(latestSession({ tool: "gemini", dir: to }).id, ID);
});

test("copySession puts a Gemini CLI chat in the target's folder for the same project, found by its marker", t => {
  const { from, to } = homes(t);
  put(join(from, APP, ".project_root"), "/Users/me/app");
  put(join(from, APP, "chats", CHAT), geminiLines());
  // The target opened the same project under another short name, and has another project under the source's name.
  put(join(to, "tmp", "app-1", ".project_root"), "/Users/me/app");
  put(join(to, "tmp", "app", ".project_root"), "/Users/me/elsewhere/app");
  const result = copySession({ tool: "gemini", fromDir: from, toDir: to, sessionId: ID });
  assert.deepEqual(result, { copied: join(realpathSync(to), "tmp", "app-1", "chats", CHAT) });
  assert.equal(readFileSync(result.copied, "utf8"), geminiLines());
  assert.deepEqual(files(to), [join("tmp", "app-1", ".project_root"), join("tmp", "app-1", "chats", CHAT), join("tmp", "app", ".project_root")]);
  // A second copy finds the same file there and writes nothing.
  assert.equal(copySession({ tool: "gemini", fromDir: from, toDir: to, sessionId: ID }).same, true);
});

test("copySession gives a Gemini CLI chat a new marked folder when the target never opened the project", t => {
  const { from, to } = homes(t);
  put(join(from, APP, ".project_root"), "/Users/me/app\n");
  put(join(from, APP, "chats", CHAT), geminiLines());
  // Both names are taken by other projects, one only in history, so the copy takes the next free name.
  put(join(to, "tmp", "app", ".project_root"), "/Users/me/elsewhere/app");
  put(join(to, "history", "app-1", ".project_root"), "/Users/me/third/app");
  const result = copySession({ tool: "gemini", fromDir: from, toDir: to, sessionId: ID });
  assert.deepEqual(result, { copied: join(realpathSync(to), "tmp", "app-2", "chats", CHAT) });
  assert.equal(readFileSync(join(to, "tmp", "app-2", ".project_root"), "utf8"), "/Users/me/app");
  // A project known only in history keeps that name, and Gemini CLI adds the marker under tmp itself.
  const other = homes(t);
  put(join(other.from, APP, ".project_root"), "/Users/me/app");
  put(join(other.from, APP, "chats", CHAT), geminiLines());
  put(join(other.to, "history", "my-app", ".project_root"), "/Users/me/app");
  assert.deepEqual(copySession({ tool: "gemini", fromDir: other.from, toDir: other.to, sessionId: ID }),
    { copied: join(realpathSync(other.to), "tmp", "my-app", "chats", CHAT) });
  assert.deepEqual(files(other.to), [join("history", "my-app", ".project_root"), join("tmp", "my-app", "chats", CHAT)]);
});

test("copySession refuses a Gemini CLI chat of another session, a subagent's, or one with no project marker", t => {
  const { from, to } = homes(t);
  put(join(from, APP, "chats", CHAT), geminiLines("0b9f6c1e-0000-4000-8000-000000000000"));
  put(join(from, APP, ".project_root"), "/Users/me/app");
  assert.match(copySession({ tool: "gemini", fromDir: from, toDir: to, sessionId: ID }).error, /No gemini session/);
  put(join(from, APP, "chats", CHAT), geminiLines(ID, "subagent"));
  assert.match(copySession({ tool: "gemini", fromDir: from, toDir: to, sessionId: ID }).error, /No gemini session/);
  // The same chat outside chats is not a session file.
  rmSync(join(from, APP, "chats"), { recursive: true });
  put(join(from, APP, "logs", CHAT), geminiLines());
  assert.match(copySession({ tool: "gemini", fromDir: from, toDir: to, sessionId: ID }).error, /No gemini session/);
  put(join(from, APP, "chats", CHAT), geminiLines());
  rmSync(join(from, APP, ".project_root"));
  assert.match(copySession({ tool: "gemini", fromDir: from, toDir: to, sessionId: ID }).error, /no \.project_root file/);
  assert.deepEqual(files(to), []);
});

test("latestSession reads a Gemini CLI chat's id from its first line and skips subagents and other folders", posix, t => {
  const { from } = homes(t);
  const aged = (file, text, seconds) => { put(file, text); utimesSync(file, seconds, seconds); };
  aged(join(from, APP, "chats", CHAT), geminiLines(), 1000);
  aged(join(from, "tmp", "other", "chats", "session-2026-11-30T11-00-11111111.jsonl"), geminiLines("11111111-2222-4333-8444-555555555555"), 2000);
  // Newer, but a subagent chat one folder deeper, a session name outside chats, a subagent header and no header.
  aged(join(from, APP, "chats", ID, "22222222-2222-4333-8444-555555555555.jsonl"), geminiLines("22222222-2222-4333-8444-555555555555", "subagent"), 9000);
  aged(join(from, APP, "logs", "session-2026-11-30T12-00-33333333.jsonl"), geminiLines("33333333-2222-4333-8444-555555555555"), 9000);
  aged(join(from, APP, "chats", "session-2026-11-30T13-00-44444444.jsonl"), geminiLines("44444444-2222-4333-8444-555555555555", "subagent"), 8000);
  aged(join(from, APP, "chats", "session-2026-11-30T14-00-55555555.jsonl"), "", 7000);
  assert.deepEqual(latestSession({ tool: "gemini", dir: from }), { id: "11111111-2222-4333-8444-555555555555", at: new Date(2000000).toISOString() });
});

// Gemini CLI v0.72.0 still resumes the one-object session-*.json files older builds wrote (packages/cli/src/utils/
// sessionUtils.ts resolveSessionById()), and writes a .jsonl beside one when it does (chatRecordingService.ts).
test("a Gemini CLI session kept as one .json object is found and copied, and its .jsonl copy wins once there is one", t => {
  const { from, to } = homes(t);
  const old = CHAT.slice(0, -1);
  const record = JSON.stringify({ sessionId: ID, projectHash: "h", startTime: "2026-11-30T10:00:00.000Z", messages: [{ id: "m1", type: "user", content: "hi" }] }, null, 2);
  put(join(from, APP, ".project_root"), "/Users/me/app");
  put(join(from, APP, "chats", old), record);
  assert.equal(latestSession({ tool: "gemini", dir: from }).id, ID);
  assert.deepEqual(copySession({ tool: "gemini", fromDir: from, toDir: to, sessionId: ID }), { copied: join(realpathSync(to), APP, "chats", old) });
  assert.equal(readFileSync(join(to, APP, "chats", old), "utf8"), record);
  // Resumed since: the .jsonl is the session and the .json its older copy, so there is still one session to copy.
  const next = homes(t);
  put(join(from, APP, "chats", CHAT), geminiLines());
  assert.deepEqual(copySession({ tool: "gemini", fromDir: from, toDir: next.to, sessionId: ID }), { copied: join(realpathSync(next.to), APP, "chats", CHAT) });
  // A .json of another session or a subagent's is not this one.
  put(join(next.from, APP, ".project_root"), "/Users/me/app");
  put(join(next.from, APP, "chats", old), JSON.stringify({ sessionId: ID, kind: "subagent", messages: [] }, null, 2));
  assert.equal(latestSession({ tool: "gemini", dir: next.from }), null);
  assert.match(copySession({ tool: "gemini", fromDir: next.from, toDir: to, sessionId: ID }).error, /No gemini session/);
});

