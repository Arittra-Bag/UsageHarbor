'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { exists, extraRoots, iso, count, project, newSummary } = require('./jsonl.cjs');

// Hermes Agent keeps only session totals, in the sessions table of <home>/state.db and <home>/profiles/<name>/state.db.
// input_tokens excludes cache reads and writes, and output_tokens already includes reasoning (the ccusage hermes adapter).

function hermesHome(home, env, platform) {
  if (env.HERMES_HOME?.trim()) return path.resolve(env.HERMES_HOME.trim());
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'hermes');
  return path.join(home, '.hermes');
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function statesIn(dir) {
  let profiles = [];
  try {
    profiles = fs.readdirSync(path.join(dir, 'profiles')).map((name) => path.join(dir, 'profiles', name, 'state.db'));
  } catch {}
  return [path.join(dir, 'state.db'), ...profiles.sort()].filter(isFile);
}

const seconds = (value) => (Number.isFinite(value) && value > 0 ? iso(value * 1000) : null);

// Totals grow while a session runs and the ledger keeps the first row per extId, so each run adds only the growth.
// A step's extId names the totals it grew from, so a lost state gives the first id again and the ledger drops it.
function toRow(record, seen) {
  let cost = 0;
  if (record.actual_cost_usd > 0) cost = record.actual_cost_usd;
  else if (record.estimated_cost_usd > 0) cost = record.estimated_cost_usd;
  const now = [record.input_tokens, record.cache_read_tokens, record.cache_write_tokens, record.output_tokens, record.reasoning_tokens]
    .map((value) => count(value) ?? 0).concat(cost);
  const before = seen[record.id] || [0, 0, 0, 0, 0, 0];
  const grown = now.map((value, i) => Math.max(0, value - (before[i] ?? 0)));
  seen[record.id] = now;
  if (!grown.slice(0, 4).some((value) => value > 0)) return null;
  const from = before[0] + before[1] + before[2] + before[3];
  const at = from ? seconds(record.ended_at) ?? seconds(record.last_at) ?? seconds(record.started_at) : seconds(record.started_at);
  if (!at) throw new Error('time');
  const [fresh, read, write, output, reasoning, spent] = grown;
  return {
    source: 'hermes',
    extId: from ? `hermes:${record.id}:${from}` : `hermes:${record.id}`,
    at,
    provider: typeof record.billing_provider === 'string' && record.billing_provider ? record.billing_provider : null,
    model: typeof record.model === 'string' && record.model.trim() ? record.model.trim() : null,
    client: 'Hermes Agent',
    project: project(record.cwd),
    branch: null,
    session: String(record.id),
    endpoint: 'hermes',
    status: 200,
    milliseconds: null,
    input: fresh + read + write,
    cached: read,
    cacheWrite: write,
    cacheWrite1h: 0,
    output,
    reasoning,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: spent > 0 ? spent : null,
    agent: null,
    via: record.source === 'cli' ? 'cli' : null,
    seat: null,
    granularity: 'session',
  };
}

async function importHermes({ home, env, platform, state, commit, onProgress, only, extra }) {
  const roots = [
    { dir: hermesHome(home, env, platform), account: null },
    ...extraRoots(extra, 'hermes', (base) => [path.join(base, '.hermes')]),
  ].filter((root) => exists(root.dir));
  let dbs = roots.flatMap(({ dir, account }) => statesIn(dir).map((file) => ({ file, account })))
    .filter((db, index, all) => all.findIndex((other) => other.file === db.file) === index);
  const summary = newSummary('hermes', 'Hermes Agent', roots.map((root) => root.dir));
  summary.found = dbs.length > 0;
  if (only) dbs = dbs.filter((db) => only.includes(db.file) || only.includes(`${db.file}-wal`));
  // One database at a time on purpose, so memory stays flat and commits land in order.
  for (const db of dbs) await importDatabase(db, { state, commit, summary });
  onProgress?.({ source: 'hermes', done: 1, total: 1, bytes: 0 });
  return summary;
}

async function importDatabase({ file, account }, { state, commit, summary }) {
  summary.files++;
  const key = `hermes:${file}`;
  summary.keys.push(key);
  let db;
  let commitError = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    const hasMessages = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages'").get();
    const last = hasMessages ? '(SELECT max(m.timestamp) FROM messages m WHERE m.session_id = s.id)' : 'NULL';
    const records = db.prepare(`SELECT s.*, ${last} AS last_at FROM sessions s`).all();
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
    summary.error = 'Could not read the Hermes Agent database.';
  } finally {
    db?.close();
  }
}

module.exports = { importHermes, hermesHome, toRow };
