"use strict";
// Switch helper: the command that resumes a session under another profile, and the opt-in copy of one session file.
// It never reads or writes a login or settings file and never runs a tool. The user runs the command.
const { closeSync, constants, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, statSync } = require("node:fs");
const { basename, dirname, join, relative, resolve, sep } = require("node:path");

const TOOLS = {
  claude: {
    env: "CLAUDE_CONFIG_DIR", resume: "claude --resume", root: "projects", depth: 1,
    named: (name, id) => name === `${id}.jsonl`,
    idOf: name => name.endsWith(".jsonl") && PLAIN_ID.test(name.slice(0, -6)) ? name.slice(0, -6) : null,
    owns: (line, id) => line.sessionId === id,
  },
  codex: {
    env: "CODEX_HOME", resume: "codex resume", root: "sessions", depth: 3,
    // sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl, newer files add _<second id> after the id.
    named: (name, id) => name.startsWith("rollout-") && name.endsWith(".jsonl") && name.includes(`-${id}`),
    idOf: name => name.match(/^rollout-[\dT-]+?-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[^.]*)?\.jsonl$/i)?.[1] ?? null,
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
  // PowerShell also ends a single-quoted string at curly quotes, so those are doubled as well. Like the POSIX form the
  // variable lasts for the one command: the script block keeps $old local and finally restores it, even after Ctrl+C.
  if (shell === "powershell") {
    return `& { $old = $env:${t.env}; try { $env:${t.env} = '${targetDir.replace(/['‘’‚‛]/g, "$&$&")}'; ${t.resume} ${sessionId} } finally { $env:${t.env} = $old } }`;
  }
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

const parses = (parts, test) => {
  try { return test(JSON.parse(Buffer.concat(parts).toString("utf8"))); } catch { return false; }
};

// Reads a line at a time and stops at the first match, so a session file of any size is never held whole.
function holds(file, test) {
  const fd = openSync(file, "r");
  try {
    const chunk = Buffer.alloc(1 << 20);
    let parts = [];
    for (let got; (got = readSync(fd, chunk, 0, chunk.length, null)) > 0;) {
      const data = chunk.subarray(0, got);
      let start = 0;
      for (let end; (end = data.indexOf(10, start)) !== -1; start = end + 1) {
        parts.push(data.subarray(start, end));
        if (parses(parts, test)) return true;
        parts = [];
      }
      // The chunk is reused, so the start of a line that runs on is copied out of it.
      parts.push(Buffer.from(data.subarray(start)));
    }
    return parses(parts, test);
  } finally {
    closeSync(fd);
  }
}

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

// The newest session file under a folder's own session root, so the card resumes a session of the folder being left.
// Only names and modification times are read, never a file's lines.
function latestSession({ tool, dir }) {
  if (!Object.hasOwn(TOOLS, tool)) throw new Error(`Unknown tool ${tool}.`);
  const t = TOOLS[tool];
  let newest = null;
  for (const file of find(join(resolve(dir), t.root), t.depth, name => t.idOf(name) !== null)) {
    const at = statSync(file).mtimeMs;
    if (!newest || at > newest.at) newest = { id: t.idOf(basename(file)), at };
  }
  return newest && { id: newest.id, at: new Date(newest.at).toISOString() };
}

module.exports = { resumeCommand, crossesBoundary, copySession, latestSession };
