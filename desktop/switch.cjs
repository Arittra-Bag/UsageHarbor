"use strict";
// Switch helper: the command that resumes a session under another profile, and the opt-in copy of one session file.
// It never reads or writes a login or settings file and never runs a tool. The user runs the command.
const { closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync,
  statSync, ftruncateSync, writeFileSync, writeSync } = require("node:fs");
const { basename, dirname, join, relative, resolve, sep } = require("node:path");

// listed: a session file's name. idOf: its session id. folder: the folder a session file must sit in, when the root
// holds other files of the same name. home: the value of env for a folder, when that is not the folder itself.
// place: where a copy goes in the target, when that is not the same place as in the source. talks: a line of the
// conversation, for a tool whose session file can hold none.
const TOOLS = {
  claude: {
    env: "CLAUDE_CONFIG_DIR", resume: "claude --resume", root: "projects", depth: 1,
    named: (name, id) => name === `${id}.jsonl`,
    listed: name => name.endsWith(".jsonl") && PLAIN_ID.test(name.slice(0, -6)),
    idOf: file => basename(file).slice(0, -6),
    owns: (line, id) => line.sessionId === id,
    // A session moved to the background starts a file that only names and titles it. The conversation stays in the file
    // it continues, which ends with a continued-in line that names the new one (seen in Claude Code 2.1.339).
    talks: line => line.type === "user" || line.type === "assistant",
  },
  codex: {
    env: "CODEX_HOME", resume: "codex resume", root: "sessions", depth: 3,
    // sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl, newer files add _<second id> after the id.
    named: (name, id) => name.startsWith("rollout-") && name.endsWith(".jsonl") && name.includes(`-${id}`),
    listed: name => ROLLOUT.test(name),
    idOf: file => basename(file).match(ROLLOUT)[1],
    owns: (line, id) => line.type === "session_meta" && line.payload?.id === id,
  },
  // Gemini CLI, checked at v0.72.0 (github.com/google-gemini/gemini-cli/tree/v0.72.0):
  // - GEMINI_CLI_HOME replaces the home folder and the data folder is <GEMINI_CLI_HOME>/.gemini
  //   (packages/core/src/utils/paths.ts homedir(), packages/core/src/config/storage.ts getGlobalGeminiDir()).
  // - The Google login is cached in <data folder>/oauth_creds.json (storage.ts getOAuthCredsPath(),
  //   packages/core/src/code_assist/oauth2.ts cacheCredentials() and fetchCachedCredentialsList()). Only with
  //   GEMINI_FORCE_ENCRYPTED_FILE_STORAGE=true does it go to one keychain entry for every folder
  //   (packages/core/src/code_assist/oauth-credential-storage.ts), which the card warns about.
  // - --resume <id> (packages/cli/src/config/config.ts) reads tmp/<project short name>/chats/session-*-<first 8 of id>.jsonl
  //   of the folder it runs with and matches sessionId in the file (packages/cli/src/utils/sessionUtils.ts
  //   resolveSessionById()). The first line of a session file is its header with sessionId and kind
  //   (packages/core/src/services/chatRecordingService.ts). Subagent chats sit one folder deeper and are left out.
  // - Older builds wrote one object per session to session-*.json, which --resume still reads. A resume writes the
  //   session again as .jsonl beside it and keeps the .json (chatRecordingService.ts).
  gemini: {
    env: "GEMINI_CLI_HOME", resume: "gemini --resume", root: "tmp", depth: 2, folder: "chats",
    home: dir => dirname(dir),
    named: (name, id) => name.startsWith("session-") && [".jsonl", ".json"].some(end => name.endsWith(`-${id.slice(0, 8)}${end}`)),
    listed: name => name.startsWith("session-") && /\.jsonl?$/.test(name),
    idOf: file => {
      let id = null;
      holds(file, line => { id = typeof line?.sessionId === "string" && line.kind !== "subagent" ? line.sessionId : null; return true; });
      return id;
    },
    owns: (line, id) => line.sessionId === id && line.kind !== "subagent",
    place: placeGemini,
  },
};
const ROLLOUT = /^rollout-[\dT-]+?-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[^.]*)?\.jsonl$/i;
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
  const value = t.home ? t.home(targetDir) : targetDir;
  if (shell === "posix") return `${t.env}='${value.replace(/'/g, "'\\''")}' ${t.resume} ${sessionId}`;
  // PowerShell also ends a single-quoted string at curly quotes, so those are doubled as well. Like the POSIX form the
  // variable lasts for the one command: the script block keeps $old local and finally restores it, even after Ctrl+C.
  if (shell === "powershell") {
    return `& { $old = $env:${t.env}; try { $env:${t.env} = '${value.replace(/['‘’‚‛]/g, "$&$&")}'; ${t.resume} ${sessionId} } finally { $env:${t.env} = $old } }`;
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
// A .json file is one object over many lines, as Gemini CLI's older session files are, so it is read whole.
function holds(file, test) {
  if (file.endsWith(".json")) return parses([readFileSync(file)], test);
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

// A tool's session files under a folder, in the folder they must sit in. A .json with a .jsonl beside it is the older
// copy of that session, so it is left out.
const sessionFiles = (t, dir, named) => find(join(dir, t.root), t.depth, named)
  .filter(file => (!t.folder || basename(dirname(file)) === t.folder) && !(file.endsWith(".json") && existsSync(file + "l")));

// Whether file starts with every byte of head, read a chunk at a time so neither is held whole.
function startsWith(file, head) {
  const size = statSync(head).size;
  if (size > statSync(file).size) return false;
  const a = openSync(file, "r"), b = openSync(head, "r");
  try {
    const x = Buffer.alloc(1 << 20), y = Buffer.alloc(1 << 20);
    for (let at = 0, got; at < size; at += got) {
      got = readSync(b, y, 0, Math.min(y.length, size - at), at);
      if (got <= 0 || readSync(a, x, 0, got, at) !== got || !x.subarray(0, got).equals(y.subarray(0, got))) return false;
    }
    return true;
  } finally {
    closeSync(a);
    closeSync(b);
  }
}

// Adds what file holds past byte at to the end of target.
// A failed append is cut back to the old size, so the target is as it was and no copied bytes go unrecorded.
function appendFrom(file, target, at) {
  const a = openSync(file, "r"), b = openSync(target, "a");
  const size = at;
  try {
    const chunk = Buffer.alloc(1 << 20);
    for (let got; (got = readSync(a, chunk, 0, chunk.length, at)) > 0; at += got) writeSync(b, chunk, 0, got);
  } catch (err) {
    ftruncateSync(b, size);
    throw err;
  } finally {
    closeSync(a);
    closeSync(b);
  }
}

const FAILED = {
  EEXIST: "The target already has a file there, so nothing was copied.",
  EACCES: "Usage Harbor may not write to that folder, so nothing was copied.",
  EPERM: "Usage Harbor may not write to that folder, so nothing was copied.",
  EROFS: "That folder is read only, so nothing was copied.",
  ENOENT: "That folder is gone, so nothing was copied.",
  ENOSPC: "The disk is full, so nothing was copied.",
};

// The byte range a Codex copy wrote, which the Codex reader keeps apart from the folder's own readings.
const noted = (tool, start, target) => (tool === "codex" ? { bytes: [start, statSync(target).size] } : {});

function copySession({ tool, fromDir, toDir, sessionId }) {
  try {
    const t = toolFor(tool, sessionId);
    const from = realpathSync(resolve(fromDir)), to = realpathSync(resolve(toDir));
    const found = sessionFiles(t, from, name => t.named(name, sessionId))
      .filter(file => inside(from, realpathSync(file)) && holds(file, line => t.owns(line, sessionId)));
    if (found.length !== 1) return { error: found.length ? `Session ${sessionId} is in more than one place under ${from}.` : `No ${tool} session ${sessionId} under ${from}.` };
    const { target, marker } = t.place ? t.place(from, to, found[0]) : { target: join(to, relative(from, found[0])) };
    let existing = dirname(target);
    while (!existsSync(existing)) existing = dirname(existing);
    if (!inside(to, realpathSync(existing))) return { error: `A link under ${to} points outside it, so nothing was copied.` };
    // The way back finds the copy made on the way out. The tools only add to a session file, so when the source starts
    // with that copy, only the turns added since are written after it. Its own bytes are never changed.
    const old = lstatSync(target, { throwIfNoEntry: false });
    if (old) {
      if (!old.isFile() || !startsWith(found[0], target)) {
        return { error: "The target already has a different copy of this session, so nothing was copied. Resume it in the folder you used last." };
      }
      if (old.size === statSync(found[0]).size) return { copied: target, same: true };
      appendFrom(found[0], target, old.size);
      return { copied: target, updated: true, ...noted(tool, old.size, target) };
    }
    mkdirSync(dirname(target), { recursive: true });
    if (marker) writeFileSync(marker.file, marker.text, { flag: "wx" });
    copyFileSync(found[0], target, constants.COPYFILE_EXCL);
    return { copied: target, ...noted(tool, 0, target) };
  } catch (err) {
    return { error: FAILED[err.code] ?? err.message };
  }
}

// Gemini CLI keeps a project's chats in tmp/<short name>/chats and finds the short name again by the .project_root file
// in that folder, which holds the project's path (packages/core/src/config/projectRegistry.ts getShortId(),
// findExistingSlugForPath() and ensureOwnershipMarkers(), at v0.72.0). The target can use another short name for the
// same project, so the copy goes to the folder whose marker names that project, under tmp or history as Gemini CLI looks,
// or to a new folder with a marker of its own, named so it takes no other project's name.
// shortcut: a short name kept only in the target's projects.json, with both its folders deleted, is not seen. Read
// projects.json too if that shows up.
const PROJECT_ROOT = ".project_root";
// As projectRegistry.ts normalizePath(): Windows paths compare without case.
const projectKey = path => (process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path));
function readMarker(file) {
  try { return readFileSync(file, "utf8").trim() || null; } catch { return null; }
}
function placeGemini(from, to, file) {
  const project = dirname(dirname(file));
  const owner = readMarker(join(project, PROJECT_ROOT));
  if (!owner) throw new Error(`The session's project folder under ${from} has no ${PROJECT_ROOT} file, so its project is not known.`);
  const bases = [join(to, "tmp"), join(to, "history")];
  const at = name => ({ target: join(to, "tmp", name, "chats", basename(file)) });
  for (const base of bases) {
    let names = [];
    try { names = readdirSync(base, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort(); } catch {}
    const name = names.find(name => {
      const other = readMarker(join(base, name, PROJECT_ROOT));
      return other && projectKey(other) === projectKey(owner);
    });
    if (name) return at(name);
  }
  const start = basename(project);
  let name = start;
  for (let n = 1; bases.some(base => existsSync(join(base, name))); n++) name = `${start}-${n}`;
  return { ...at(name), marker: { file: join(to, "tmp", name, PROJECT_ROOT), text: owner } };
}

// The newest session file under a folder's own session root, so the card resumes a session of the folder being left.
// Only names and modification times are read, and for Gemini CLI the first line of a file, which holds its id. For
// Claude Code a file of 1 MiB or less is also read up to its first message, so the stub of a session moved to the
// background is passed over for the file it continues, which holds the conversation. A larger file is no stub, so it
// is taken unread, and the search stops at the first file that qualifies.
function latestSession({ tool, dir }) {
  if (!Object.hasOwn(TOOLS, tool)) throw new Error(`Unknown tool ${tool}.`);
  const t = TOOLS[tool];
  const files = sessionFiles(t, resolve(dir), t.listed).map(file => {
    const { mtimeMs, size } = statSync(file);
    return { file, at: mtimeMs, size };
  }).sort((a, b) => b.at - a.at);
  for (const { file, at, size } of files) {
    const id = t.idOf(file);
    if (id && (!t.talks || size > 1 << 20 || holds(file, t.talks))) return { id, at: new Date(at).toISOString() };
  }
  return null;
}

// Adds a copy's byte range to { [file]: [[start, end]] } and forgets files that are gone, so the list stays small.
function noteCopy(copied, { copied: file, bytes }) {
  const kept = Object.entries(copied && typeof copied === "object" && !Array.isArray(copied) ? copied : {}).filter(([known]) => existsSync(known));
  const next = Object.fromEntries(kept);
  next[file] = [...(next[file] ?? []), bytes];
  return next;
}

module.exports = { resumeCommand, crossesBoundary, copySession, latestSession, noteCopy };
