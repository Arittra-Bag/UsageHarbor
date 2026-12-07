'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { iso, project, newSummary, BATCH } = require('./jsonl.cjs');

// Crush keeps one crush.db per project and lists the projects in a registry, so only folders named there (or added by
// the person) are read, never a disk scan. Sessions carry a running USD cost, but prompt_tokens and completion_tokens are
// overwritten each turn with the context size, not summed (tokscale crush.rs), so tokens stay null.
// Child sessions roll their cost into the root, so only root sessions count. Times are Unix seconds.
// The ledger keeps the first row of an id, so each run emits only the cost a session added since the run before.
const LIST = `SELECT id, cost, updated_at, created_at FROM sessions
  WHERE parent_session_id IS NULL AND cost > 0 ORDER BY updated_at, id`;
const MODEL = `SELECT model FROM messages WHERE session_id = ? AND model IS NOT NULL AND model <> ''
  GROUP BY model ORDER BY count(*) DESC LIMIT 1`;

// Crush's own order: CRUSH_GLOBAL_DATA, XDG_DATA_HOME, LOCALAPPDATA on Windows, then ~/.local/share.
function registryPath(home, env, platform) {
  let base = path.join(home, '.local', 'share', 'crush');
  if (env.CRUSH_GLOBAL_DATA) base = env.CRUSH_GLOBAL_DATA;
  else if (env.XDG_DATA_HOME) base = path.join(env.XDG_DATA_HOME, 'crush');
  else if (platform === 'win32') base = path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'crush');
  return path.join(base, 'projects.json');
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function registered(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entries = (Array.isArray(data) ? data : data?.projects ?? []).filter((entry) => typeof entry?.path === 'string' && entry.path);
    return entries.map((entry) => {
      const dataDir = typeof entry.data_dir === 'string' && entry.data_dir ? entry.data_dir : '.crush';
      return { dir: entry.path, file: path.join(path.resolve(entry.path, dataDir), 'crush.db'), account: null, fromRegistry: true };
    });
  } catch {
    return [];
  }
}

// Registered projects and one database per extra folder (a project folder, its .crush folder, or the .db itself).
function databases(home, env, platform, extra) {
  const found = registered(registryPath(home, env, platform));
  for (const root of extra || []) {
    if (root?.source !== 'crush' || typeof root.path !== 'string' || !root.path) continue;
    const base = path.resolve(root.path);
    const file = [path.join(base, '.crush', 'crush.db'), path.join(base, 'crush.db'), base].find(isFile);
    if (!file) continue;
    const dir = path.basename(path.dirname(file)) === '.crush' ? path.dirname(path.dirname(file)) : path.dirname(file);
    found.push({ dir, file, account: typeof root.label === 'string' ? root.label : null, fromRegistry: false });
  }
  return found.filter((db, index) => isFile(db.file) && found.findIndex((other) => other.file === db.file) === index);
}


// from is the session's cost before this growth in millionths of a dollar, so a growth under a cent still gets its own id.
// The id names where a step grew from, not the cost reached, so a lost state gives the first id again and the ledger drops it.
function toRow(record, model, dir, from, added) {
  const seconds = record.updated_at || record.created_at;
  // Some builds may write milliseconds, which are already past the year 5000 as seconds.
  const at = iso(seconds >= 1e11 ? seconds : seconds * 1000);
  if (!at || !seconds) throw new Error('time');
  return {
    source: 'crush',
    extId: `crush:${record.id}:${from}`,
    at,
    provider: null,
    model: typeof model === 'string' ? model : null,
    client: 'Crush',
    project: project(dir),
    branch: null,
    session: record.id,
    endpoint: 'crush',
    status: 200,
    milliseconds: null,
    input: null,
    cached: null,
    cacheWrite: null,
    cacheWrite1h: null,
    output: null,
    reasoning: null,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: added / 1e6,
    agent: null,
    via: 'cli',
    seat: null,
    granularity: 'session',
  };
}

async function importCrush({ home, env, platform, state, commit, onProgress, only, extra }) {
  let dbs = databases(home, env, platform, extra);
  const summary = newSummary('crush', 'Crush', dbs.map((db) => path.dirname(db.file)));
  summary.found = dbs.length > 0;
  if (only) dbs = dbs.filter((db) => only.includes(db.file) || only.includes(`${db.file}-wal`));
  // One database at a time on purpose, so memory stays flat and commits land in order.
  for (const db of dbs) await importDatabase(db, { state, commit, onProgress, summary });
  return summary;
}

function sessionRepairs(saved, dir) {
  const proj = project(dir);
  if (!proj) return null;
  const ids = Object.keys(saved);
  return ids.length ? ids.map((session) => ({ source: 'crush', session, project: proj })) : null;
}

// State is one entry per database: { sessions: { <session id>: [updated_at, cost in micros] } }.
async function importDatabase({ dir, file, account, fromRegistry }, { state, commit, onProgress, summary }) {
  summary.files++;
  const key = `crush:${file}`;
  summary.keys.push(key);
  let db;
  let commitError = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    const list = db.prepare(LIST).all();
    const modelOf = db.prepare(MODEL);
    const saved = state[key]?.sessions && typeof state[key].sessions === 'object' ? state[key].sessions : {};
    // Sessions not reached yet keep their saved totals, so a run that stops part way never counts them from zero again.
    const sessions = Object.fromEntries(list.filter(({ id }) => Array.isArray(saved[id])).map(({ id }) => [id, saved[id]]));
    let repairProjects = fromRegistry ? sessionRepairs(saved, dir) : null;
    let rows = [];
    let dirty = false;
    const send = (batch) => Promise.resolve(commit(batch)).catch((error) => {
      commitError = error;
      throw error;
    });
    const save = () => {
      const batch = { rows, states: { [key]: { sessions } }, limits: null, ...(repairProjects && { repairProjects }) };
      rows = [];
      dirty = false;
      repairProjects = null;
      return send(batch);
    };
    for (const record of list) {
      const before = sessions[record.id];
      try {
        const micros = Math.round(record.cost * 1e6);
        if (!Number.isSafeInteger(micros)) throw new Error('cost');
        if (before?.[1] === micros) {
          // The newest time an unchanged cost was seen, so an older stale copy cannot lower the baseline after it.
          if (record.updated_at > before[0]) {
            sessions[record.id] = [record.updated_at, micros];
            dirty = true;
          }
          continue;
        }
        // A lower cost at the same or an older time is a stale copy of the database, so the saved baseline stays.
        if (micros < before?.[1] && record.updated_at <= before[0]) continue;
        const from = Number.isSafeInteger(before?.[1]) ? before[1] : 0;
        const added = micros - from;
        sessions[record.id] = [record.updated_at, micros];
        dirty = true;
        if (added <= 0) continue;
        const row = toRow(record, modelOf.get(record.id)?.model, dir, from, added);
        row.account = account;
        rows.push(row);
        summary.rows++;
        if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
      } catch {
        summary.skipped++;
      }
      if (rows.length >= BATCH) await save();
    }
    if (dirty) await save();
    else if (repairProjects) await send({ rows: [], states: {}, limits: null, repairProjects });
    onProgress?.({ source: 'crush', done: 1, total: 1, bytes: 0 });
  } catch {
    // A commit failure is rethrown, a read failure only marks this source as unreadable.
    if (commitError) throw commitError;
    summary.error = 'Could not read a Crush database.';
  } finally {
    db?.close();
  }
}

module.exports = { importCrush, registryPath };
