'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { exists, extraRoots, iso, count, project, newSummary } = require('./jsonl.cjs');

// Goose keeps only session totals, in the sessions table of <data dir>/sessions/sessions.db. Its paths come from etcetera's
// choose_app_strategy (Block, Block, goose): XDG on macOS and Linux, %APPDATA%\Block\goose\data on Windows, and
// GOOSE_PATH_ROOT/data when set. Older macOS builds used ~/Library/Application Support, which is read as well.
// There is no cache split, so accumulated_input_tokens is the whole prompt.

function sessionDirs(home, env, platform) {
  const root = env.GOOSE_PATH_ROOT?.trim();
  if (root && path.isAbsolute(root)) return [path.join(root, 'data', 'sessions')];
  if (platform === 'win32') return [path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Block', 'goose', 'data', 'sessions')];
  const dirs = [path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'goose', 'sessions')];
  if (platform === 'darwin') dirs.push(path.join(home, 'Library', 'Application Support', 'goose', 'sessions'));
  return dirs;
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

// SQLite CURRENT_TIMESTAMP text is UTC without a zone.
function utc(value) {
  if (typeof value !== 'string' || !value) return null;
  return iso(/(?:[zZ]|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value.replace(' ', 'T')}Z`);
}

function modelOf(json) {
  try {
    // Accepts the column as TEXT or as a BLOB.
    const name = JSON.parse(typeof json === 'string' ? json : Buffer.from(json).toString())?.model_name;
    return typeof name === 'string' && name.trim() ? name.trim() : null;
  } catch {
    return null;
  }
}

// Totals grow while a session runs and the ledger keeps the first row per extId, so each run adds only the growth.
// A step's extId names the totals it grew from, so a lost state gives the first id again and the ledger drops it.
function toRow(record, seen) {
  const now = [count(record.accumulated_input_tokens) ?? count(record.input_tokens) ?? 0,
    count(record.accumulated_output_tokens) ?? count(record.output_tokens) ?? 0];
  const before = seen[record.id] || [0, 0];
  const [input, output] = now.map((value, i) => Math.max(0, value - (before[i] ?? 0)));
  seen[record.id] = now;
  if (!input && !output) return null;
  const from = before[0] + before[1];
  const at = from ? utc(record.updated_at) ?? utc(record.created_at) : utc(record.created_at);
  if (!at) throw new Error('time');
  return {
    source: 'goose',
    extId: from ? `goose:${record.id}:${from}` : `goose:${record.id}`,
    at,
    provider: typeof record.provider_name === 'string' && record.provider_name ? record.provider_name : null,
    model: modelOf(record.model_config_json),
    client: 'Goose',
    project: project(record.working_dir),
    branch: null,
    session: String(record.id),
    endpoint: 'goose',
    status: 200,
    milliseconds: null,
    input,
    cached: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    output,
    reasoning: null,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: null,
    agent: null,
    via: null,
    seat: null,
    granularity: 'session',
  };
}

async function importGoose({ home, env, platform, state, commit, onProgress, only, extra }) {
  const roots = [
    ...sessionDirs(home, env, platform).map((dir) => ({ dir, account: null })),
    ...extraRoots(extra, 'goose', (base) => [path.join(base, 'data', 'sessions'), path.join(base, 'sessions'), path.join(base, 'goose', 'sessions')]),
  ].filter((root) => exists(root.dir));
  let dbs = roots.map(({ dir, account }) => ({ file: path.join(dir, 'sessions.db'), account }))
    .filter((db, index, all) => isFile(db.file) && all.findIndex((other) => other.file === db.file) === index);
  const summary = newSummary('goose', 'Goose', roots.map((root) => root.dir));
  summary.found = dbs.length > 0;
  if (only) dbs = dbs.filter((db) => only.includes(db.file) || only.includes(`${db.file}-wal`));
  // One database at a time on purpose, so memory stays flat and commits land in order.
  for (const db of dbs) await importDatabase(db, { state, commit, summary });
  onProgress?.({ source: 'goose', done: 1, total: 1, bytes: 0 });
  return summary;
}

async function importDatabase({ file, account }, { state, commit, summary }) {
  summary.files++;
  const key = `goose:${file}`;
  summary.keys.push(key);
  let db;
  let commitError = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    const records = db.prepare('SELECT * FROM sessions').all();
    const seen = { ...state[key]?.seen };
    const rows = [];
    for (const record of records) {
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
    // shortcut: one commit per database, fine for thousands of sessions. Page it like opencode.cjs if that grows.
    try {
      await commit({ rows, states: { [key]: { seen } }, limits: null });
    } catch (error) {
      commitError = error;
      throw error;
    }
  } catch {
    // A commit failure is rethrown, a read failure only marks this source as unreadable.
    if (commitError) throw commitError;
    summary.error = 'Could not read the Goose database.';
  } finally {
    db?.close();
  }
}

module.exports = { importGoose, sessionDirs, toRow };
