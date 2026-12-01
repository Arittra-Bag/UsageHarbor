'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const HEAD = 300;
const BATCH = 2000;
// A wanted line longer than this is counted as bad and skipped. Usage lines are kilobytes.
const MAX_LINE = 64 * 1024 * 1024;
const CHUNK = 1024 * 1024;

function listFiles(root, suffixes) {
  try {
    return fs.readdirSync(root, { recursive: true })
      .filter((name) => suffixes.some((suffix) => name.endsWith(suffix)))
      .map((name) => path.join(root, name))
      .sort();
  } catch {
    return [];
  }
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
async function scanLines(chunks, start, wants, onLine) {
  const head = Buffer.alloc(HEAD);
  let headLength = 0;
  let mode = 'head';
  let parts = [];
  let kept = 0;
  let at = start;
  let end = start;
  let tooLong = 0;
  for await (const chunk of chunks) {
    let pos = 0;
    while (pos < chunk.length) {
      const newline = chunk.indexOf(10, pos);
      const stop = newline === -1 ? chunk.length : newline;
      if (mode === 'head') {
        const take = Math.min(stop - pos, HEAD - headLength);
        chunk.copy(head, headLength, pos, pos + take);
        headLength += take;
        pos += take;
        if (headLength === HEAD || newline !== -1) {
          mode = wants(head.toString('latin1', 0, headLength)) ? 'keep' : 'skip';
          if (mode === 'keep') {
            parts = [Buffer.from(head.subarray(0, headLength))];
            kept = headLength;
          }
        }
      }
      if (mode === 'keep' && pos < stop) {
        parts.push(chunk.subarray(pos, stop));
        kept += stop - pos;
        if (kept > MAX_LINE) {
          mode = 'skip';
          parts = [];
          tooLong++;
        }
      }
      if (newline === -1) break;
      end = at + newline + 1;
      if (mode === 'keep') {
        const pending = onLine(Buffer.concat(parts, kept).toString('utf8'), end);
        if (pending) await pending;
      }
      mode = 'head';
      headLength = 0;
      parts = [];
      kept = 0;
      pos = newline + 1;
    }
    at += chunk.length;
  }
  return { end, read: at - start, tooLong };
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

function project(cwd) {
  return typeof cwd === 'string' && cwd ? path.basename(cwd.replace(/[\\/]+$/, '')) || null : null;
}

function newSummary(id, name, roots) {
  // keys lists the read position keys this run saw, so positions of deleted files can be forgotten.
  return { id, name, found: false, roots, files: 0, rows: 0, bytes: 0, lastAt: null, error: null, skipped: 0, keys: [] };
}

// Reads every file from its saved offset. source: { id, keyPrefix, wants(head), newCtx(), onLine(line, ctx, emit) }.
// .jsonl.zst files cannot be resumed mid-stream, so they are read whole whenever their size or mtime changes.
async function importFiles({ source, files, state, commit, summary, onProgress, limits }) {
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
    // Device and inode as BigInt strings tell a replaced file from an appended one without losing precision.
    let identity = `${stat.dev}:${stat.ino}`;
    try {
      const big = fs.statSync(file, { bigint: true });
      identity = `${big.dev}:${big.ino}`;
    } catch { /* The number form above still tells files apart on this machine. */ }
    const previous = state[key];
    // A saved position is trusted only for the same file. Without a matching identity the file is read again from the
    // start, and ids keep the calls it already gave from counting twice.
    const replaced = Boolean(previous && previous.identity !== identity);
    if (!replaced && previous && previous.size === stat.size && previous.mtimeMs === stat.mtimeMs) continue;
    let offset = Number.isSafeInteger(previous?.offset) ? previous.offset : 0;
    let ctx = previous?.ctx && typeof previous.ctx === 'object' ? previous.ctx : source.newCtx();
    if (zst || replaced || offset > stat.size) {
      offset = 0;
      ctx = source.newCtx();
    }
    let rows = [];
    const emit = (row) => {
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
    const onLine = (text, end) => {
      try {
        source.onLine(JSON.parse(text), ctx, emit);
      } catch {
        summary.skipped++;
      }
      // An unfinished file is saved with size null so the next run resumes it from this offset.
      if (rows.length >= BATCH) return flush(zst ? null : { size: null, mtimeMs: null, offset: end, ctx: { ...ctx }, identity });
      return null;
    };
    try {
      const result = await scanLines(openChunks(file, offset, stat.size), offset, source.wants, onLine);
      summary.bytes += zst ? stat.size : result.read;
      summary.skipped += result.tooLong;
      await flush({ size: stat.size, mtimeMs: stat.mtimeMs, offset: zst ? 0 : result.end, ctx: zst ? null : { ...ctx }, identity });
    } catch (error) {
      // A failed commit stops the run. After a read error the rows read so far are stored and the offset stays.
      if (commitError) throw commitError;
      summary.skipped++;
      if (rows.length) await flush(null);
    }
    onProgress?.({ source: source.id, done, total: files.length, bytes: summary.bytes });
  }
}

module.exports = { HEAD, BATCH, MAX_LINE, listFiles, exists, scanLines, importFiles, iso, count, project, newSummary };
