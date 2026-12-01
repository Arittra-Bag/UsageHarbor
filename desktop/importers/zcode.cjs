'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { iso, count, project, newSummary, BATCH } = require('./jsonl.cjs');

// ZCode (z.ai) keeps one row per model request in model_usage of ~/.zcode/cli/db/db.sqlite, on every system.
// input_tokens already includes cache reads and writes. Times are epoch milliseconds.
const DB = ['cli', 'db', 'db.sqlite'];

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function text(value) {
  return typeof value === 'string' && value ? value : null;
}

function toRow(record) {
  const at = iso(record.started_at);
  if (!at) throw new Error('time');
  const input = count(record.input_tokens);
  const output = count(record.output_tokens);
  const read = Math.min(count(record.cache_read_input_tokens) ?? 0, input ?? 0);
  const write = Math.min(count(record.cache_creation_input_tokens) ?? 0, (input ?? 0) - read);
  const reasoning = count(record.reasoning_tokens);
  // Reasoning sits inside output_tokens unless the stored total shows it was counted on top.
  const total = count(record.total);
  const apart = reasoning > 0 && input !== null && output !== null && total === input + output + reasoning;
  const extra = apart ? reasoning : 0;
  const elapsed = record.completed_at - record.started_at;
  return {
    source: 'zcode',
    extId: `zcode:${record.id}`,
    at,
    provider: text(record.provider_id) ?? 'zai',
    model: text(record.model_id),
    client: 'ZCode',
    project: project(record.directory),
    branch: null,
    session: text(record.session_id),
    endpoint: 'zcode',
    status: 200,
    milliseconds: Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null,
    input,
    cached: read,
    cacheWrite: write,
    cacheWrite1h: 0,
    output: output === null ? null : output + extra,
    reasoning,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: null,
    agent: null,
  };
}

// The default database and one per extra folder (a ZCode home, the folder holding it, or the .sqlite itself).
function databases(home, extra) {
  const found = [{ file: path.join(home, '.zcode', ...DB), account: null }];
  for (const root of extra || []) {
    if (root?.source !== 'zcode' || typeof root.path !== 'string' || !root.path) continue;
    const base = path.resolve(root.path);
    const file = [path.join(base, ...DB), path.join(base, '.zcode', ...DB), base].find(isFile);
    if (file) found.push({ file, account: typeof root.label === 'string' ? root.label : null });
  }
  return found.filter((db, index) => isFile(db.file) && found.findIndex((other) => other.file === db.file) === index);
}

async function importZCode({ home, state, commit, onProgress, only, extra }) {
  let dbs = databases(home, extra);
  const summary = newSummary('zcode', 'ZCode', dbs.map((db) => path.dirname(db.file)));
  summary.found = dbs.length > 0;
  if (only) dbs = dbs.filter((db) => only.includes(db.file) || only.includes(`${db.file}-wal`));
  // One database at a time on purpose, so memory stays flat and commits land in order.
  for (const db of dbs) await importDatabase(db, { state, commit, onProgress, summary });
  return summary;
}

// Columns newer or older builds may lack read as NULL.
function column(columns, name) {
  return columns.has(name) ? `m.${name}` : 'NULL';
}

async function importDatabase({ file, account }, { state, commit, onProgress, summary }) {
  summary.files++;
  let db;
  let commitError = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    const columns = new Set(db.prepare('PRAGMA table_info(model_usage)').all().map((row) => row.name));
    if (!columns.size) return;
    // A request is read once it finishes. Its finish time is the cursor, so rows written in progress come in later.
    const done = columns.has('status') ? "m.status = 'completed'" : 'm.completed_at IS NOT NULL';
    const page = db.prepare(`SELECT m.id, m.session_id, m.model_id, m.started_at, m.completed_at,
        COALESCE(m.completed_at, m.started_at) AS mark, m.input_tokens, m.output_tokens, m.reasoning_tokens,
        ${column(columns, 'cache_read_input_tokens')} AS cache_read_input_tokens,
        ${column(columns, 'cache_creation_input_tokens')} AS cache_creation_input_tokens,
        ${column(columns, 'computed_total_tokens')} AS total, ${column(columns, 'provider_id')} AS provider_id, s.directory
      FROM model_usage m LEFT JOIN session s ON s.id = m.session_id
      WHERE ${done} AND (COALESCE(m.completed_at, m.started_at) > ? OR (COALESCE(m.completed_at, m.started_at) = ? AND m.id > ?))
      ORDER BY mark, m.id LIMIT ?`);
    const key = `zcode:${file}`;
    summary.keys.push(key);
    let mark = state[key] || { time: 0, id: '' };
    for (let slice = page.all(mark.time, mark.time, mark.id, BATCH); slice.length; slice = page.all(mark.time, mark.time, mark.id, BATCH)) {
      const rows = [];
      for (const record of slice) {
        try {
          const row = toRow(record);
          if (!row.input && !row.output && !row.reasoning) continue;
          row.account = account;
          rows.push(row);
          if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
        } catch {
          summary.skipped++;
        }
      }
      const last = slice.at(-1);
      mark = { time: last.mark, id: last.id };
      summary.rows += rows.length;
      try {
        await commit({ rows, states: { [key]: mark }, limits: null });
      } catch (error) {
        commitError = error;
        throw error;
      }
    }
    onProgress?.({ source: 'zcode', done: 1, total: 1, bytes: 0 });
  } catch {
    // A commit failure is rethrown, a read failure only marks this source as unreadable.
    if (commitError) throw commitError;
    summary.error = 'Could not read the ZCode database.';
  } finally {
    db?.close();
  }
}

module.exports = { importZCode, toRow };
