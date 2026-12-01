'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { iso, count, project, newSummary, BATCH, exists, collect, importJsonFiles } = require('./jsonl.cjs');

// OpenCode stores tokens.input without cache reads and writes, and tokens.output without reasoning
// (packages/core/src/session/usage.ts: input = nonCachedInputTokens, output = visibleOutputTokens, and its
// own cost bills output + reasoning). Rows here use OpenAI semantics: input is the total prompt and output is billed.
// Older builds keep messages in `message`, newer ones in `session_message`. The same id in both dedupes by extId.
const TABLES = [
  {
    name: 'message',
    sql: `SELECT m.id, m.session_id, m.time_updated, m.data, NULL AS directory FROM message m
      WHERE (m.time_updated > ? OR (m.time_updated = ? AND m.id > ?)) AND json_extract(m.data, '$.role') = 'assistant'
      ORDER BY m.time_updated, m.id LIMIT ?`,
    model: (data) => [data.providerID, data.modelID],
  },
  {
    name: 'session_message',
    sql: `SELECT m.id, m.session_id, m.time_updated, m.data, s.directory FROM session_message m
      LEFT JOIN session_v2 s ON s.id = m.session_id
      WHERE (m.time_updated > ? OR (m.time_updated = ? AND m.id > ?)) AND m.type = 'assistant'
      ORDER BY m.time_updated, m.id LIMIT ?`,
    model: (data) => [data.model?.providerID, data.model?.id],
  },
];

function dataDir(home, env) {
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'opencode');
}

function databasePath(home, env) {
  return path.join(dataDir(home, env), 'opencode.db');
}

// Release channels other than latest and beta write opencode-<channel>.db beside opencode.db (tokscale README).
function channelDatabases(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => /^opencode-[\w.-]+\.db$/.test(name)).sort().map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

function toRow(record, table) {
  const data = typeof record.data === 'string' ? JSON.parse(record.data) : record.data;
  const tokens = data.tokens;
  // An unfinished message has no completion time. Finishing it bumps time_updated, so it is read again then.
  if (!tokens || !data.time?.completed) return null;
  const [provider, model] = table.model(data);
  const at = iso(data.time.created ?? data.time.completed);
  if (!at) throw new Error('time');
  const fresh = count(tokens.input);
  const read = count(tokens.cache?.read) ?? 0;
  const write = count(tokens.cache?.write) ?? 0;
  const output = count(tokens.output);
  const reasoning = count(tokens.reasoning);
  const elapsed = data.time.completed - data.time.created;
  return {
    source: 'opencode',
    extId: `opencode:${record.id}`,
    at,
    provider: typeof provider === 'string' ? provider : null,
    model: typeof model === 'string' ? model : null,
    client: 'OpenCode',
    project: project(data.path?.cwd ?? record.directory),
    branch: null,
    session: record.session_id,
    endpoint: 'opencode',
    status: 200,
    milliseconds: Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null,
    input: fresh === null ? null : fresh + read + write,
    cached: read,
    cacheWrite: write,
    cacheWrite1h: 0,
    output: output === null ? null : output + (reasoning ?? 0),
    reasoning,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: Number.isFinite(data.cost) && data.cost > 0 ? data.cost : null,
    agent: null,
  };
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

// The default database, its channel siblings, OPENCODE_DB, and one per extra folder (a data folder, its opencode folder,
// or the .db itself). OpenCode resolves a relative OPENCODE_DB against its data folder.
function databases(home, env, extra) {
  const dir = dataDir(home, env);
  const found = [databasePath(home, env), ...channelDatabases(dir)].map((file) => ({ file, account: null }));
  if (env.OPENCODE_DB && env.OPENCODE_DB !== ':memory:') found.push({ file: path.resolve(dir, env.OPENCODE_DB), account: null });
  for (const root of extra || []) {
    if (root?.source !== 'opencode' || typeof root.path !== 'string' || !root.path) continue;
    const base = path.resolve(root.path);
    const file = [path.join(base, 'opencode.db'), path.join(base, 'opencode', 'opencode.db'), base].find(isFile);
    if (file) found.push({ file, account: typeof root.label === 'string' ? root.label : null });
  }
  return found.filter((db, index) => isFile(db.file) && found.findIndex((other) => other.file === db.file) === index);
}

// Builds before 1.2 kept one JSON file per message in storage/message/<session>/<message>.json.
// Each call keeps the extId of its message id in every store, so the ledger counts a call seen twice once.
const LEGACY = {
  id: 'opencode',
  keyPrefix: 'opencode:json',
  onFile(data, file, emit, skip) {
    if (data?.role !== 'assistant') return;
    const id = typeof data.id === 'string' ? data.id : path.basename(file, '.json');
    const session = typeof data.sessionID === 'string' ? data.sessionID : path.basename(path.dirname(file));
    try {
      const row = toRow({ id, session_id: session, data, directory: null }, TABLES[0]);
      if (row) emit(row);
    } catch {
      skip();
    }
  },
};

async function importOpenCode({ home, env, state, commit, onProgress, only, extra }) {
  let dbs = databases(home, env, extra);
  const legacyDir = path.join(dataDir(home, env), 'storage', 'message');
  const hasLegacy = exists(legacyDir);
  const summary = newSummary('opencode', 'OpenCode', [...dbs.map((db) => path.dirname(db.file)), ...(hasLegacy ? [legacyDir] : [])]);
  summary.found = dbs.length > 0 || hasLegacy;
  // A quick run reads a database only when it or its write-ahead log changed.
  if (only) dbs = dbs.filter((db) => only.includes(db.file) || only.includes(`${db.file}-wal`));
  for (const db of dbs) await importDatabase(db, { state, commit, onProgress, summary });
  if (hasLegacy) {
    const accounts = collect([{ dir: legacyDir, account: null }], ['.json'], only);
    await importJsonFiles({ source: LEGACY, files: [...accounts.keys()], state, commit, summary, onProgress, accounts });
  }
  return summary;
}

async function importDatabase({ file, account }, { state, commit, onProgress, summary }) {
  summary.files++;
  let db;
  let commitError = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
    for (const table of TABLES) {
      if (!tables.has(table.name) || (table.name === 'session_message' && !tables.has('session_v2'))) continue;
      // The cursor belongs to one database file, so pointing XDG_DATA_HOME elsewhere starts that file from the top.
      const key = `opencode:${file}:${table.name}`;
      summary.keys.push(key);
      let mark = state[key] || { time: 0, id: '' };
      const page = db.prepare(table.sql);
      // Pages of BATCH rows keep a large first import from holding every message in memory at once.
      for (let slice; (slice = page.all(mark.time, mark.time, mark.id, BATCH)).length;) {
        const rows = [];
        for (const record of slice) {
          try {
            const row = toRow(record, table);
            if (!row) continue;
            row.account = account;
            rows.push(row);
            if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
          } catch {
            summary.skipped++;
          }
        }
        const last = slice.at(-1);
        mark = { time: last.time_updated, id: last.id };
        summary.rows += rows.length;
        try {
          await commit({ rows, states: { [key]: mark }, limits: null });
        } catch (error) {
          commitError = error;
          throw error;
        }
      }
      onProgress?.({ source: 'opencode', done: 1, total: 1, bytes: 0 });
    }
  } catch (error) {
    if (commitError) throw commitError;
    summary.error = 'Could not read the OpenCode database.';
  } finally {
    db?.close();
  }
}

module.exports = { importOpenCode, databasePath, toRow };
