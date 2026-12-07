'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { createHash } = require('node:crypto');

const HEAD = 300;
const BATCH = 2000;
// A wanted line longer than this is counted as bad and skipped. Usage lines are kilobytes.
const MAX_LINE = 64 * 1024 * 1024;
const CHUNK = 1024 * 1024;
// Wider than the fields JSONL lines often end with alike, so a rewrite that lands on the same line end is still caught.
const TAIL = 1024;

function comparePaths(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function listFiles(root, suffixes, onError) {
  const found = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      onError?.(error, dir);
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (suffixes.some((suffix) => full.endsWith(suffix))) found.push(full);
    }
  }
  return found.sort(comparePaths);
}

// True when file sits somewhere below dir.
function inside(dir, file) {
  const rel = path.relative(dir, file);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// roots: [{ dir, account }]. Lists each root's files, or with `only` keeps the given files under it, so a quick run
// skips folder discovery. A file under two roots belongs to the first, keeping one read position per file.
// Returns a Map of file to account label (null for default folders).
function collect(roots, suffixes, only) {
  const accounts = new Map();
  for (const { dir, account, server } of roots) {
    const files = only ? only.filter((file) => inside(dir, file) && suffixes.some((suffix) => file.endsWith(suffix)))
      : listFiles(dir, suffixes, () => { accounts.partialError = true; });
    for (const file of files) {
      if (!accounts.has(file)) accounts.set(file, account ?? null);
      // An overlapping local root still reads the mirror's quotas as server readings.
      if (server) (accounts.servers ??= new Map()).set(file, server);
    }
  }
  return accounts;
}

// The extra folders the person added for one source. derive(folder) names the folders the tool keeps under its home;
// a folder that has none of them is read as is.
function extraRoots(extra, id, derive) {
  const roots = [];
  for (const root of extra || []) {
    if (root?.source !== id || typeof root.path !== 'string' || !root.path) continue;
    const base = path.resolve(root.path);
    const dirs = derive(base).filter(exists);
    for (const dir of dirs.length ? dirs : [base].filter(exists)) roots.push({ dir, account: typeof root.label === 'string' ? root.label : null,
      ...(root.server && { server: root.server }) });
  }
  return roots;
}

function exists(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

// Calls onLine(text, end) for each complete line whose first HEAD bytes pass wants(head), where end is the byte
// position just past its newline. Other lines are dropped chunk by chunk without being buffered.
// Resolves with the position just past the last newline, so a partial last line is read again next time.
// tail() there and the third onLine argument hash the TAIL bytes before that position as this scan read them, with
// before holding the bytes ahead of start, so a file rewritten during the scan is caught by the next run.
async function scanLines(chunks, start, wants, onLine, before = Buffer.alloc(0)) {
  const head = Buffer.alloc(HEAD);
  let headLength = 0;
  let mode = 'head';
  let parts = [];
  let kept = 0;
  let at = start;
  let end = start;
  let tooLong = 0;
  let back = before.subarray(Math.max(0, before.length - TAIL));
  let endAt = [back, back.subarray(0, 0)];
  const tailAt = ([a, b]) => () => digest(Buffer.concat([a, b]).subarray(-TAIL));
  // Takes the line's bytes from pos to stop: its first HEAD bytes decide whether it is kept, then a kept line grows
  // until MAX_LINE. Returns where the line's bytes in this chunk end.
  const take = (chunk, pos, stop, complete) => {
    if (mode === 'head') {
      const length = Math.min(stop - pos, HEAD - headLength);
      chunk.copy(head, headLength, pos, pos + length);
      headLength += length;
      pos += length;
      if (headLength === HEAD || complete) mode = wants(head.toString('latin1', 0, headLength)) ? 'keep' : 'skip';
      if (mode === 'keep') {
        parts = [Buffer.from(head.subarray(0, headLength))];
        kept = headLength;
      }
    }
    if (mode !== 'keep' || pos >= stop) return;
    parts.push(chunk.subarray(pos, stop));
    kept += stop - pos;
    if (kept > MAX_LINE) {
      mode = 'skip';
      parts = [];
      tooLong++;
    }
  };
  for await (const chunk of chunks) {
    let pos = 0;
    while (pos < chunk.length) {
      const newline = chunk.indexOf(10, pos);
      const complete = newline !== -1;
      take(chunk, pos, complete ? newline : chunk.length, complete);
      if (!complete) break;
      end = at + newline + 1;
      endAt = [back, chunk.subarray(0, newline + 1)];
      const pending = mode === 'keep' ? onLine(Buffer.concat(parts, kept).toString('utf8'), end, tailAt(endAt)) : null;
      if (pending) await pending;
      mode = 'head';
      headLength = 0;
      parts = [];
      kept = 0;
      pos = newline + 1;
    }
    at += chunk.length;
    back = chunk.length >= TAIL ? chunk.subarray(chunk.length - TAIL) : Buffer.concat([back, chunk]).subarray(-TAIL);
  }
  return { end, read: at - start, tooLong, tail: tailAt(endAt) };
}

function openChunks(file, start, size) {
  const raw = fs.createReadStream(file, { start, end: Math.max(start, size - 1), highWaterMark: CHUNK });
  if (!file.endsWith('.zst')) return size > start ? raw : [];
  const unzip = zlib.createZstdDecompress({ chunkSize: CHUNK });
  raw.on('error', (error) => unzip.destroy(error));
  return raw.pipe(unzip);
}

function iso(value) {
  const time = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function trimEndSlashes(value) {
  let end = value.length;
  while (end > 0 && (value[end - 1] === '/' || value[end - 1] === '\\')) end--;
  return value.slice(0, end);
}

// Conservative check for user home roots (/Users/name, /home/name, /root, C:\Users\name, or drive roots)
// so home-scoped containers like ~/.t3/worktrees/<repo>/<wt> resolve to <repo> instead of the user folder.
function isHomeDir(parts, prefixLen) {
  if (prefixLen <= 0) return false;
  if (/^[a-z]:$/i.test(parts[0])) {
    if (prefixLen === 1) return true;
    return prefixLen === 3 && parts[1].toLowerCase() === 'users';
  }
  return (prefixLen === 2 && (parts[0] === 'Users' || parts[0] === 'home')) || (prefixLen === 1 && parts[0] === 'root');
}

const GENERIC_ROOT_DIRS = new Set(['desktop', 'documents', 'downloads', 'projects', 'repos', 'workspace', 'workspaces', 'code', 'dev', 'tmp']);

function isGenericRoot(parts) {
  if (parts.length <= 1) return true;
  if (isHomeDir(parts, parts.length)) return true;
  return isHomeDir(parts, parts.length - 1) && GENERIC_ROOT_DIRS.has(parts[parts.length - 1].toLowerCase());
}

function normalizedParts(cwd) {
  if (typeof cwd !== 'string' || !cwd) return [];
  const clean = trimEndSlashes(cwd);
  return clean ? clean.split(/[\\/]+/).filter(Boolean) : [];
}

function isSubpath(rootParts, childParts) {
  if (!rootParts.length || childParts.length < rootParts.length) return false;
  for (let i = 0; i < rootParts.length; i++) {
    // A Windows drive letter can be written in either case (C: and c:), the rest is compared as written.
    const drive = i === 0 && /^[a-z]:$/i.test(rootParts[0]) && rootParts[0].toLowerCase() === childParts[0].toLowerCase();
    if (rootParts[i] !== childParts[i] && !drive) return false;
  }
  return true;
}

function project(cwd) {
  const parts = normalizedParts(cwd);
  if (!parts.length) return null;
  const lower = parts.map((part) => part.toLowerCase());

  for (let i = 0; i < parts.length; i++) {
    const seg = lower[i];
    const after = parts.slice(i + 1);
    // A generic folder under home, like ~/repos/wt/service or ~/projects/worktrees/Shop, holds ordinary repositories.
    const shelf = isHomeDir(parts, i - 1) && GENERIC_ROOT_DIRS.has(lower[i - 1]);
    if (seg === 'worktrees' && after.length >= 1) {
      const prev = i > 0 ? lower[i - 1] : null;
      // Central Codex worktrees under home: ~/.codex/worktrees/<hash-or-slug>/<repo>[/...] -> <repo>
      if (prev === '.codex' && i - 1 > 0 && isHomeDir(parts, i - 1) && after.length >= 2) {
        return after[1] || null;
      }
      // Central Codex worktrees on custom roots: .../.codex/worktrees/<hex-hash>/<repo>[/...] -> <repo>
      if (prev === '.codex' && after.length >= 2 && /^[a-f0-9]{4,16}$/i.test(after[0])) {
        return after[1] || null;
      }
      // Hidden tool worktree directories (.claude/worktrees, .codex/worktrees, .t3/worktrees, .cursor/worktrees, .git/worktrees)
      if (['.claude', '.codex', '.t3', '.cursor', '.git'].includes(prev)) {
        if (i - 1 > 0 && !isHomeDir(parts, i - 1) && parts[i - 2]) return parts[i - 2];
        if (after[0]) return after[0];
      }
      // In-repo <repo>/worktrees/<branch> vs home ~/worktrees/<repo>/<branch>
      if (i > 0 && !shelf && !isHomeDir(parts, i) && parts[i - 1]) return parts[i - 1];
      if (i > 0 && isHomeDir(parts, i) && after[0]) return after[0];
    }
    if ((seg === '.worktrees' || seg === 'wt' || seg === '.wt') && after.length >= 1) {
      if (i > 0 && !shelf && !isHomeDir(parts, i) && parts[i - 1]) return parts[i - 1];
      if (i > 0 && isHomeDir(parts, i) && after[0]) return after[0];
    }
    if ((seg === '.claude-worktrees' || seg === 'claude-worktrees') && after[0]) {
      return after[0];
    }
    if (seg === 'workspaces' && i > 0 && lower[i - 1] === 'conductor' && after[0]) {
      return after[0];
    }
  }
  return parts[parts.length - 1] || null;
}

// Anchors mid-session directory switches into subdirectories (like wt/<branch> or research_notes/<dir>)
// back to the session's initial project folder when that root is a real repository directory.
function sessionProject(cwd, rootCwd) {
  if (!rootCwd || !cwd) return project(cwd);
  const rootParts = normalizedParts(rootCwd);
  const childParts = normalizedParts(cwd);
  if (rootParts.length && childParts.length && !isGenericRoot(rootParts) && isSubpath(rootParts, childParts)) {
    return project(rootCwd);
  }
  return project(cwd);
}

// Device and inode as BigInt strings tell a replaced file from an appended one without losing precision.
function identityOf(file, stat) {
  try {
    const big = fs.statSync(file, { bigint: true });
    return `${big.dev}:${big.ino}`;
  } catch {
    return `${stat.dev}:${stat.ino}`;
  }
}

// Plan limits describe the default account, the one the window and alerts show, so a file from an added folder offers none.
const NO_LIMITS = { offer() {} };

// A hash of the bytes just before a read position, or null when the file cannot be read.
const digest = (bytes) => createHash('sha256').update(bytes).digest('base64');

// The TAIL bytes before offset, or null when they cannot all be read.
function bytesBefore(file, offset) {
  const buffer = Buffer.alloc(Math.min(offset, TAIL));
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    return fs.readSync(fd, buffer, 0, buffer.length, offset - buffer.length) === buffer.length ? buffer : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

// Keeps the newest limit reading seen this run and hands it to the next commit once, as { [id]: value }.
function limitTracker(id) {
  let newest = null;
  let fresh = false;
  return {
    offer(value) {
      if (!newest || value.at >= newest.at) {
        newest = value;
        fresh = true;
      }
    },
    take() {
      if (!fresh) return null;
      fresh = false;
      return { [id]: newest };
    },
  };
}

function newSummary(id, name, roots) {
  // keys lists the read position keys this run saw, so positions of deleted files can be forgotten.
  return { id, name, found: false, roots: [...new Set(roots)], files: 0, rows: 0, bytes: 0, lastAt: null, error: null, skipped: 0, keys: [] };
}

// Reads every file from its saved offset. source: { id, keyPrefix, wants(head), newCtx(), onLine(line, ctx, emit, file) }.
// .jsonl.zst files cannot be resumed mid-stream, so they are read whole whenever their size or mtime changes.
// accounts: optional Map of file to the label of the extra folder it came from.
async function importFiles({ source, files, state, commit, summary, onProgress, limits, accounts }) {
  if (accounts?.partialError) summary.error ||= 'Some log folders could not be read.';
  if (!files.length) return;
  const canUnzip = typeof zlib.createZstdDecompress === 'function';
  let done = 0;
  for (const file of files) {
    done++;
    const key = `${source.keyPrefix}:${file}`;
    summary.keys.push(key);
    const zst = file.endsWith('.zst');
    if (zst && !canUnzip) continue;
    summary.files++;
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      summary.skipped++;
      continue;
    }
    const server = accounts?.servers?.get(file);
    // Read existing mirrors again once so a previously skipped quota can be recovered from the same log.
    const identity = server ? `${server}:${identityOf(file, stat)}` : identityOf(file, stat);
    const previous = state[key];
    // A saved position is trusted only for the same file. Without a matching identity the file is read again from the
    // start, and ids keep the calls it already gave from counting twice.
    const replaced = Boolean(previous && previous.identity !== identity);
    if (!replaced && previous && previous.size === stat.size && previous.mtimeMs === stat.mtimeMs) continue;
    let offset = Number.isSafeInteger(previous?.offset) ? previous.offset : 0;
    let ctx = previous?.ctx && typeof previous.ctx === 'object' ? previous.ctx : source.newCtx();
    // A log rewritten in place keeps its identity, so the bytes before the offset must match too. Older states have no tail.
    // shortcut: only the TAIL bytes before the offset are compared, so an earlier line replaced by one of the same length
    // with that tail unchanged is missed. The tools only append, and a rewritten mirror changes the tail. Hash the whole
    // prefix if a source ever edits earlier lines in place.
    let before = zst || replaced || offset > stat.size ? null : bytesBefore(file, offset);
    if (!before || (previous?.tail && digest(before) !== previous.tail)) {
      offset = 0;
      ctx = source.newCtx();
      before = Buffer.alloc(0);
    }
    let rows = [];
    const account = accounts?.get(file) ?? null;
    const emit = (row) => {
      row.account = account;
      rows.push(row);
      summary.rows++;
      if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
    };
    let commitError = null;
    const flush = (fileState) => {
      const batch = { rows, states: fileState ? { [key]: fileState } : {}, limits: limits?.take() ?? null };
      rows = [];
      return Promise.resolve(commit(batch)).catch((error) => {
        commitError = error;
        throw error;
      });
    };
    const onLine = (text, end, tail) => {
      try {
        source.onLine(JSON.parse(text), ctx, emit, file, end);
      } catch {
        summary.skipped++;
      }
      // An unfinished file is saved with size null so the next run resumes it from this offset.
      if (rows.length >= BATCH) {
        return flush(zst ? null : { size: null, mtimeMs: null, offset: end, tail: tail(), ctx: { ...ctx }, identity });
      }
      return null;
    };
    try {
      // Files are read one at a time, and each one's rows are stored before the next is read. NOSONAR marks that order as meant.
      const result = await scanLines(openChunks(file, offset, stat.size), offset, source.wants, onLine, before); // NOSONAR
      summary.bytes += zst ? stat.size : result.read;
      summary.skipped += result.tooLong;
      await flush({ size: stat.size, mtimeMs: stat.mtimeMs, offset: zst ? 0 : result.end, tail: zst ? null : result.tail(), // NOSONAR
        ctx: zst ? null : { ...ctx }, identity });
    } catch (error) {
      // A failed commit stops the run. After a read error the rows read so far are stored and the offset stays.
      if (commitError) throw commitError;
      summary.skipped++;
      if (rows.length) await flush(null);
    }
    onProgress?.({ source: source.id, done, total: files.length, bytes: summary.bytes });
  }
}

// Reads whole JSON files that are rewritten in place, again whenever size, mtime or identity changes.
// source: { id, keyPrefix, onFile(data, file, emit, skip), stamp?(file) }. A file that does not parse yet (mid write)
// keeps its old state and is tried again next run; the source skips bad entries one by one through skip(). stamp names
// the state of another file the source reads with this one, so a change there reads this file again.
async function importJsonFiles({ source, files, state, commit, summary, onProgress, accounts }) {
  if (accounts?.partialError) summary.error ||= 'Some log folders could not be read.';
  let done = 0;
  for (const file of files) {
    done++;
    const key = `${source.keyPrefix}:${file}`;
    summary.keys.push(key);
    summary.files++;
    const rows = [];
    let fileState = null;
    try {
      const stat = fs.statSync(file);
      const identity = identityOf(file, stat);
      const previous = state[key];
      const stamp = source.stamp?.(file) ?? null;
      if (previous && previous.identity === identity && previous.size === stat.size && previous.mtimeMs === stat.mtimeMs
        && (previous.stamp ?? null) === stamp) continue;
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      summary.bytes += stat.size;
      const account = accounts?.get(file) ?? null;
      source.onFile(data, file, (row) => {
        row.account = account;
        rows.push(row);
      }, () => summary.skipped++);
      fileState = { size: stat.size, mtimeMs: stat.mtimeMs, identity, ...(stamp !== null && { stamp }) };
    } catch {
      summary.skipped++;
      continue;
    }
    for (const row of rows) {
      summary.rows++;
      if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
    }
    // The file's state goes with its last batch, so a stop part way reads the whole file again next run.
    for (let at = 0; at === 0 || at < rows.length; at += BATCH) {
      const last = at + BATCH >= rows.length;
      await commit({ rows: rows.slice(at, at + BATCH), states: last ? { [key]: fileState } : {}, limits: null });
    }
    onProgress?.({ source: source.id, done, total: files.length, bytes: summary.bytes });
  }
}

// An organization or account id as the 16 hex characters the ledger keeps for a seat. An importer hashes the id as
// it reads it, because its ctx is saved with the file's read position and the raw id must never reach the ledger.
const seatHash = (id) => (typeof id === 'string' && id ? createHash('sha256').update(id).digest('hex').slice(0, 16) : null);

// One SQLite file of session totals (Goose, Hermes): read each session, turn it into a growth row against the totals
// seen before, and commit once with the totals now seen. records(db) returns the session rows.
// shortcut: one commit per database, fine for thousands of sessions. Page it like opencode.cjs if that grows.
async function importSessionTotals({ file, account }, { state, commit, summary }, { source, name, records, toRow }) {
  summary.files++;
  const key = `${source}:${file}`;
  summary.keys.push(key);
  let db;
  let commitError = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    const seen = { ...state[key]?.seen };
    const rows = [];
    for (const record of records(db)) {
      try {
        const row = toRow(record, seen);
        if (!row) continue;
        row.account = account;
        rows.push(row);
        if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
      } catch {
        summary.skipped++;
      }
    }
    summary.rows += rows.length;
    try {
      await commit({ rows, states: { [key]: { seen } }, limits: null });
    } catch (error) {
      commitError = error;
      throw error;
    }
  } catch {
    // A commit failure is rethrown, a read failure only marks this source as unreadable.
    if (commitError) throw commitError;
    summary.error = `Could not read the ${name} database.`;
  } finally {
    db?.close();
  }
}

module.exports = {
  HEAD, BATCH, MAX_LINE, listFiles, exists, inside, collect, extraRoots, scanLines, importFiles, importJsonFiles, iso, count, project, sessionProject,
  newSummary, limitTracker, NO_LIMITS, identityOf, seatHash, importSessionTotals,
};
