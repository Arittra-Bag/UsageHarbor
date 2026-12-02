'use strict';
// Parts ported from CodeBurn (https://github.com/getagentseal/codeburn), MIT License, Copyright (c) 2026 AgentSeal.

const fs = require('node:fs');
const path = require('node:path');
const { exists, collect, extraRoots, iso, count, project, newSummary, identityOf, BATCH } = require('./jsonl.cjs');

// Antigravity keeps one SQLite file per conversation at ~/.gemini/<app>/conversations/<cascade id>.db on every system.
// Each gen_metadata row is one finished model call, stored as a protobuf blob. The older .pb conversations can only be
// decoded by the running app, so they are not read.
const APPS = {
  antigravity: ['Antigravity', 'desktop'], 'antigravity-ide': ['Antigravity IDE', 'desktop'], 'antigravity-cli': ['Antigravity CLI', 'cli'],
};

// The standalone app writes only a placeholder for the model. These are the ids its own catalog gave them on
// 6 Oct 2026 (CodeBurn's table). A later build can point a placeholder at another model.
const PLACEHOLDERS = {
  MODEL_PLACEHOLDER_M16: 'gemini-3.1-pro-high', MODEL_PLACEHOLDER_M37: 'gemini-3.1-pro-high', MODEL_PLACEHOLDER_M36: 'gemini-3.1-pro-low',
  MODEL_PLACEHOLDER_M84: 'gemini-3.5-flash-high', MODEL_PLACEHOLDER_M18: 'gemini-3-flash', MODEL_PLACEHOLDER_M318: 'gemini-3.8-flash-high',
  MODEL_PLACEHOLDER_M319: 'gemini-3.8-flash-medium', MODEL_PLACEHOLDER_M320: 'gemini-3.8-flash-low',
  MODEL_PLACEHOLDER_M35: 'claude-sonnet-4-6', MODEL_PLACEHOLDER_M26: 'claude-opus-4-6-thinking',
};

// Returns [value, next position] or null. A value past 2^53 loses precision and is turned away by count() later.
function varint(buf, pos) {
  let value = 0;
  for (let shift = 0; pos < buf.length && shift < 70; shift += 7) {
    const byte = buf[pos++];
    value += (byte & 0x7f) * 2 ** shift;
    if (byte < 0x80) return [value, pos];
  }
  return null;
}

// One protobuf message as [field number, value] pairs: a number for a varint, a Buffer for the rest.
// Reading stops at the first byte that does not fit, keeping the fields before it.
function fields(buf) {
  const out = [];
  for (let pos = 0; Buffer.isBuffer(buf) && pos < buf.length;) {
    const key = varint(buf, pos);
    if (!key) break;
    const wire = key[0] % 8;
    pos = key[1];
    let size = null;
    if (wire === 1) size = 8;
    else if (wire === 5) size = 4;
    if (wire === 0 || wire === 2) {
      const next = varint(buf, pos);
      if (!next) break;
      pos = next[1];
      if (wire === 0) {
        out.push([Math.floor(key[0] / 8), next[0]]);
        continue;
      }
      size = next[0];
    }
    if (size === null || pos + size > buf.length) break;
    out.push([Math.floor(key[0] / 8), buf.subarray(pos, pos + size)]);
    pos += size;
  }
  return out;
}

const get = (list, number) => list.find((field) => field[0] === number)?.[1];
const tokens = (list, number) => count(get(list, number)) ?? 0;

function text(list, number) {
  const value = get(list, number);
  if (!Buffer.isBuffer(value) || !value.length) return null;
  const string = value.toString('utf8');
  return /[\u0000-\u0008\u000e-\u001f\u007f�]/.test(string) ? null : string;
}

// A time is written as an ISO string, a Timestamp message (seconds in 1, nanos in 2) or a bare unix number.
function time(list, number) {
  const value = get(list, number);
  if (value === undefined) return null;
  let ms;
  if (typeof value === 'number') ms = value < 1e12 ? value * 1000 : value;
  else {
    const string = text(list, number);
    if (string && iso(string)) return iso(string);
    const stamp = fields(value);
    ms = get(stamp, 1) * 1000 + Math.floor((get(stamp, 2) || 0) / 1e6);
  }
  return ms > 0 && ms < 8.64e15 ? iso(ms) : null;
}

// Display names such as "Gemini 3.1 Pro (High)" become model ids, the same ones CodeBurn gives them.
function fromDisplay(name) {
  const lower = name.toLowerCase();
  const tier = (...tiers) => {
    const word = tiers.find((one) => lower.includes(one));
    return word ? `-${word}` : '';
  };
  if (lower.includes('3.5 flash')) return `gemini-3.5-flash${tier('high', 'medium', 'low')}`;
  if (lower.includes('3.1 pro')) return `gemini-3.1-pro${tier('high', 'low')}`;
  if (lower.includes('3.1 flash')) return `gemini-3.1-flash${tier('image', 'lite')}`;
  if (lower.includes('3 flash')) return 'gemini-3-flash';
  if (lower.includes('3 pro')) return 'gemini-3-pro';
  return null;
}

// chat: field 19 is the model config id, 20 repeats key and value pairs (model_enum among them), 21 is the display name.
function modelOf(chat) {
  const pairs = chat.filter((field) => field[0] === 20).map((field) => fields(field[1]));
  const placeholder = text(pairs.find((pair) => text(pair, 1) === 'model_enum') ?? [], 2);
  const display = text(chat, 21);
  if (!display && Object.hasOwn(PLACEHOLDERS, placeholder ?? '')) return PLACEHOLDERS[placeholder];
  const raw = (display && fromDisplay(display)) ?? text(chat, 19) ?? placeholder ?? display;
  return raw && !raw.startsWith('MODEL_PLACEHOLDER_') ? raw : null;
}

// The conversation's metadata blob holds the workspace as a file:/// address.
function projectOf(db) {
  try {
    const blob = db.prepare('SELECT data FROM trajectory_metadata_blob').all().map((row) => Buffer.from(row.data ?? '').toString('utf8')).join(' ');
    const address = /file:\/\/\/[^\x00-\x08\x0e-\x1f\x7f"'\s]+/i.exec(blob)?.[0];
    return address ? project(decodeURIComponent(new URL(address).pathname)) : null;
  } catch {
    return null;
  }
}

// usage is ModelUsageStats: 2 input without cache, 3 output (thinking plus reply), 4 cache write, 5 cache read,
// 9 thinking, 10 reply, 11 response id. Rows here count the whole prompt as input and thinking inside output.
function toRow(record, ctx) {
  const root = fields(Buffer.from(record.data ?? ''));
  const chat = fields(get(root, 1));
  const usage = fields(get(chat, 4));
  const cached = tokens(usage, 5);
  const cacheWrite = tokens(usage, 4);
  const input = tokens(usage, 2) + cached + cacheWrite;
  const thinking = tokens(usage, 9);
  // The total wins over its two parts when it is there, as it does in CodeBurn.
  const total = count(get(usage, 3));
  const output = total ?? thinking + tokens(usage, 10);
  if (!input && !output) return null;
  const response = text(usage, 11);
  // The standalone app leaves the call's own time out. Its first step (root field 2 lists the step numbers) has it.
  const steps = get(root, 2);
  let first;
  if (typeof steps === 'number') first = steps;
  else if (Buffer.isBuffer(steps)) first = varint(steps, 0)?.[0];
  const at = time(fields(get(chat, 9)), 4) ?? (first === undefined ? null : ctx.stepTime(first)) ?? ctx.mtime;
  return {
    source: 'antigravity', extId: `antigravity:${ctx.session}:${response && /^\S+$/.test(response) ? response : record.idx}`, at,
    provider: 'antigravity', model: modelOf(chat), client: ctx.client, project: ctx.project(), branch: null, session: ctx.session,
    endpoint: 'antigravity', status: 200, milliseconds: null, input, cached, cacheWrite, cacheWrite1h: 0, output,
    reasoning: Math.min(thinking, output), speed: null, geo: null, keyHint: null, knownCost: null, agent: null, via: ctx.via, seat: null,
  };
}

async function importDatabase(file, account, { state, commit, summary }) {
  summary.files++;
  const key = `antigravity:${file}`;
  summary.keys.push(key);
  let db;
  let commitError = null;
  const save = (rows, states) => Promise.resolve(commit({ rows, states, limits: null })).catch((error) => {
    commitError = error;
    throw error;
  });
  try {
    const stat = fs.statSync(file);
    const identity = identityOf(file, stat);
    // A live conversation writes its -wal before the .db itself. An empty one, which a read can leave behind, holds nothing.
    const wal = fs.statSync(`${file}-wal`, { throwIfNoEntry: false });
    const seen = `${stat.size}:${stat.mtimeMs}:${wal?.size ? `${wal.size}:${wal.mtimeMs}` : ''}`;
    const saved = state[key];
    if (saved?.identity === identity && saved.seen === seen) return;
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((entry) => entry.name));
    if (!tables.has('gen_metadata')) return;
    const top = db.prepare('SELECT max(idx) AS top FROM gen_metadata').get().top ?? -1;
    // A replaced file numbers its rows again, so its old cursor would skip them. Reading it again from the start is
    // safe, because each row's id keeps a call already stored from counting twice.
    let mark = saved?.identity === identity && Number.isSafeInteger(saved.idx) && saved.idx <= top ? saved.idx : -1;
    const step = tables.has('steps') ? db.prepare('SELECT metadata FROM steps WHERE idx = ?') : null;
    const [client, via] = APPS[path.basename(path.dirname(path.dirname(file)))] ?? ['Antigravity', null];
    let workspace;
    const ctx = {
      session: path.basename(file, '.db'), client, via,
      // shortcut: a call with no time of its own or of its first step is dated by the file's last change, upgrade if such calls turn out common.
      mtime: iso(stat.mtimeMs),
      project: () => {
        if (workspace === undefined) workspace = projectOf(db);
        return workspace;
      },
      stepTime: (idx) => time(fields(Buffer.from(step?.get(idx)?.metadata ?? '')), 1),
    };
    const page = db.prepare('SELECT idx, data FROM gen_metadata WHERE idx > ? ORDER BY idx LIMIT ?');
    for (let slice = page.all(mark, BATCH); slice.length; slice = page.all(mark, BATCH)) {
      const rows = [];
      for (const record of slice) {
        try {
          const row = toRow(record, ctx);
          if (!row) continue;
          row.account = account;
          rows.push(row);
          if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
        } catch {
          summary.skipped++;
        }
      }
      mark = slice.at(-1).idx;
      summary.rows += rows.length;
      await save(rows, { [key]: { idx: mark, identity } });
    }
    // Saved once every row is read, so a run cut short still opens the file next time.
    await save([], { [key]: { idx: mark, identity, seen } });
  } catch {
    if (commitError) throw commitError;
    // One locked or broken conversation is tried again next run and does not fail the others.
    summary.skipped++;
  } finally {
    db?.close();
  }
}

async function importAntigravity({ home, state, commit, onProgress, only, extra }) {
  const dirs = (base) => Object.keys(APPS).map((app) => path.join(base, app, 'conversations'));
  const roots = [
    ...dirs(path.join(home, '.gemini')).map((dir) => ({ dir, account: null })),
    ...extraRoots(extra, 'antigravity', (base) => [...dirs(base), ...dirs(path.join(base, '.gemini'))]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('antigravity', 'Antigravity', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  // A live conversation changes its write-ahead log before the .db itself.
  const accounts = collect(roots, ['.db'], only?.map((file) => file.replace(/-wal$/, '')));
  let done = 0;
  for (const [file, account] of accounts) {
    await importDatabase(file, account, { state, commit, summary });
    onProgress?.({ source: 'antigravity', done: ++done, total: accounts.size, bytes: 0 });
  }
  return summary;
}

module.exports = { importAntigravity };
