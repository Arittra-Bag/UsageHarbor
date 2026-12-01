"use strict";
// Switch helper: the command that resumes a session under another profile, and the opt-in copy of one session file.
// It never reads or writes a login or settings file and never runs a tool. The user runs the command.
const { constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } = require("node:fs");
const { dirname, join, relative, resolve, sep } = require("node:path");

const TOOLS = {
  claude: {
    env: "CLAUDE_CONFIG_DIR", resume: "claude --resume", root: "projects", depth: 1,
    named: (name, id) => name === `${id}.jsonl`,
    owns: (line, id) => line.sessionId === id,
  },
  codex: {
    env: "CODEX_HOME", resume: "codex resume", root: "sessions", depth: 3,
    // sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl, newer files add _<second id> after the id.
    named: (name, id) => name.startsWith("rollout-") && name.endsWith(".jsonl") && name.includes(`-${id}`),
    owns: (line, id) => line.type === "session_meta" && line.payload?.id === id,
  },
};
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const WORK = /team|enterprise|business|edu/i;

function toolFor(tool, sessionId) {
  if (!Object.hasOwn(TOOLS, tool)) throw new Error(`Unknown tool ${tool}.`);
  if (typeof sessionId !== "string" || !PLAIN_ID.test(sessionId)) throw new Error("A session id may hold only letters, digits, dashes and underscores.");
  return TOOLS[tool];
}

function resumeCommand({ tool, targetDir, sessionId, shell }) {
  const t = toolFor(tool, sessionId);
  if (typeof targetDir !== "string" || !targetDir) throw new Error("A target folder is needed.");
  if (shell === "posix") return `${t.env}='${targetDir.replace(/'/g, "'\\''")}' ${t.resume} ${sessionId}`;
  // PowerShell also ends a single-quoted string at curly quotes, so those are doubled as well.
  if (shell === "powershell") return `$env:${t.env} = '${targetDir.replace(/['‘’‚‛]/g, "$&$&")}'; ${t.resume} ${sessionId}`;
  throw new Error(`Unknown shell ${shell}.`);
}

const kind = seat => (seat?.orgType ? (WORK.test(seat.orgType) ? "work" : "personal") : null);

function crossesBoundary(from, to) {
  const a = kind(from), b = kind(to);
  if (a && b && a !== b) return true;
  // A missing id counts as a crossing, since a missed warning could move work code into a personal account.
  return !from?.orgId || !to?.orgId || from.orgId !== to.orgId;
}

const inside = (root, path) => path === root || path.startsWith(root + sep);

function find(dir, depth, named) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  // Dirents do not follow links, so a linked folder or file is never picked up.
  return entries.flatMap(e => (depth > 0
    ? (e.isDirectory() ? find(join(dir, e.name), depth - 1, named) : [])
    : (e.isFile() && named(e.name) ? [join(dir, e.name)] : [])));
}

const holds = (file, test) => readFileSync(file, "utf8").split("\n").some(text => {
  try { return test(JSON.parse(text)); } catch { return false; }
});

function copySession({ tool, fromDir, toDir, sessionId }) {
  try {
    const t = toolFor(tool, sessionId);
    const from = realpathSync(resolve(fromDir)), to = realpathSync(resolve(toDir));
    const found = find(join(from, t.root), t.depth, name => t.named(name, sessionId))
      .filter(file => inside(from, realpathSync(file)) && holds(file, line => t.owns(line, sessionId)));
    if (found.length !== 1) return { error: found.length ? `Session ${sessionId} is in more than one place under ${from}.` : `No ${tool} session ${sessionId} under ${from}.` };
    const target = join(to, relative(from, found[0]));
    let existing = dirname(target);
    while (!existsSync(existing)) existing = dirname(existing);
    if (!inside(to, realpathSync(existing))) return { error: `A link under ${to} points outside it, so nothing was copied.` };
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(found[0], target, constants.COPYFILE_EXCL);
    return { copied: target };
  } catch (err) {
    return { error: err.code === "EEXIST" ? "The target already has a file there, so nothing was copied." : err.message };
  }
}

module.exports = { resumeCommand, crossesBoundary, copySession };
