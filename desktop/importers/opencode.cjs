'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { iso, count, project, newSummary, BATCH, exists, collect } = require('./jsonl.cjs');

// OpenCode stores tokens.input without cache reads and writes, and tokens.output without reasoning
// (packages/core/src/session/usage.ts: input = nonCachedInputTokens, output = visibleOutputTokens, and its
// own cost bills output + reasoning). Rows here use OpenAI semantics: input is the total prompt and output is billed.
// Older builds keep messages in `message`, newer ones in `session_message`. The same id in both dedupes by extId.
// A fork copies earlier messages into the new session under new ids and keeps their times, so OpenCode's own stats
// (packages/core/src/session/stats.ts) leave out messages older than their forked session, as forkCopies does here.
// A compaction row carries the
// summary calls' usage, which no assistant row repeats.
const TABLES = [
  {
    name: 'message',
    sql: `SELECT m.id, m.session_id, m.time_updated, m.data, NULL AS directory, NULL AS type FROM message m
      WHERE (m.time_updated > ? OR (m.time_updated = ? AND m.id > ?)) AND json_extract(m.data, '$.role') = 'assistant'
      ORDER BY m.time_updated, m.id LIMIT ?`,
    model: (data) => [data.providerID, data.modelID],
  },
  {
    name: 'session_message',
    sql: `SELECT m.id, m.session_id, m.time_updated, m.data, s.directory, m.type FROM session_message m
      LEFT JOIN session_v2 s ON s.id = m.session_id
      WHERE (m.time_updated > ? OR (m.time_updated = ? AND m.id > ?)) AND m.type IN ('assistant', 'compaction')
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
  // A compaction has no completion time, only a status, and most of them cost nothing.
  const compaction = record.type === 'compaction';
  const done = compaction ? data.status === 'completed' || data.status === 'failed' : data.time?.completed;
  if (!tokens || !done) return null;
  if (compaction && !tokens.input && !tokens.output && !tokens.reasoning && !tokens.cache?.read && !tokens.cache?.write) return null;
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
// One state per session folder, from its file count, sizes and newest mtime, keeps 100,000 message files from meaning
// 100,000 states. A changed folder is read again whole.
async function importLegacy(dir, { state, commit, summary, onProgress, only }) {
  const folders = [...new Set([...collect([{ dir, account: null }], ['.json'], only).keys()].map((file) => path.dirname(file)))];
  let done = 0;
  for (const folder of folders) {
    done++;
    const key = `opencode:json:${folder}`;
    summary.keys.push(key);
    const rows = [];
    let seen;
    // A file that does not parse yet (mid write) leaves the folder's state as it was, so it is tried again next run.
    let torn = false;
    try {
      const files = fs.readdirSync(folder).filter((name) => name.endsWith('.json')).map((name) => path.join(folder, name));
      const stats = files.map((file) => fs.statSync(file));
      summary.files += files.length;
      seen = `${files.length}:${stats.reduce((sum, stat) => sum + stat.size, 0)}:${stats.reduce((max, stat) => Math.max(max, stat.mtimeMs), 0)}`;
      if (state[key]?.seen === seen) continue;
      files.forEach((file, index) => {
        let data;
        try {
          data = JSON.parse(fs.readFileSync(file, 'utf8'));
          summary.bytes += stats[index].size;
        } catch {
          summary.skipped++;
          torn = true;
          return;
        }
        if (data?.role !== 'assistant') return;
        const id = typeof data.id === 'string' ? data.id : path.basename(file, '.json');
        const session = typeof data.sessionID === 'string' ? data.sessionID : path.basename(folder);
        try {
          const row = toRow({ id, session_id: session, data, directory: null }, TABLES[0]);
          if (row) rows.push({ ...row, account: null });
        } catch {
          summary.skipped++;
        }
      });
    } catch {
      summary.skipped++;
      continue;
    }
    for (const row of rows) {
      summary.rows++;
      if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
    }
    for (let at = 0; at === 0 || at < rows.length; at += BATCH) {
      const last = at + BATCH >= rows.length;
      await commit({ rows: rows.slice(at, at + BATCH), states: last && !torn ? { [key]: { seen } } : {}, limits: null });
    }
    onProgress?.({ source: 'opencode', done, total: folders.length, bytes: summary.bytes });
  }
}

async function importOpenCode({ home, env, state, commit, onProgress, only, extra }) {
  let dbs = databases(home, env, extra);
  const legacyDir = path.join(dataDir(home, env), 'storage', 'message');
  const hasLegacy = exists(legacyDir);
  const summary = newSummary('opencode', 'OpenCode', [...dbs.map((db) => path.dirname(db.file)), ...(hasLegacy ? [legacyDir] : [])]);
  summary.found = dbs.length > 0 || hasLegacy;
  // A quick run reads a database only when it or its write-ahead log changed.
  if (only) dbs = dbs.filter((db) => only.includes(db.file) || only.includes(`${db.file}-wal`));
  for (const db of dbs) await importDatabase(db, { state, commit, onProgress, summary });
  if (hasLegacy) await importLegacy(legacyDir, { state, commit, summary, onProgress, only });
  return summary;
}

// The ids of the messages a fork copied into its new session. The old `message` table can hold the same copies.
function forkCopies(db) {
  const has = (table, name) => db.prepare(`PRAGMA table_info(${table})`).all().some((column) => column.name === name);
  if (!has('session_v2', 'fork_session_id') || !has('session_v2', 'time_created') || !has('session_message', 'time_created')) return new Set();
  return new Set(db.prepare(`SELECT m.id FROM session_message m JOIN session_v2 s ON s.id = m.session_id
    WHERE s.fork_session_id IS NOT NULL AND m.time_created < s.time_created`).all().map((row) => row.id));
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
    const copies = tables.has('session_message') && tables.has('session_v2') ? forkCopies(db) : new Set();
    for (const table of TABLES) {
      if (!tables.has(table.name) || (table.name === 'session_message' && !tables.has('session_v2'))) continue;
      // The cursor belongs to one database file, so pointing XDG_DATA_HOME elsewhere starts that file from the top.
      // The session_message key ends in :2 so that 2.0.1's position is not found and the table is read once more from
      // the top: its compactions were skipped then. Message ids are unchanged, so the ledger adds only what is new.
      const key = `opencode:${file}:${table.name}${table.name === 'session_message' ? ':2' : ''}`;
      summary.keys.push(key);
      let mark = state[key] || { time: 0, id: '' };
      // Earlier versions stored the copies. A read from the top asks the ledger to drop them, before any row goes in.
      if (table.name === 'session_message' && !state[key] && copies.size) {
        const drop = [...copies].map((id) => ({ source: 'opencode', extId: `opencode:${id}` }));
        try {
          await commit({ rows: [], states: {}, limits: null, drop });
        } catch (error) {
          commitError = error;
          throw error;
        }
      }
      const page = db.prepare(table.sql);
      // Pages of BATCH rows keep a large first import from holding every message in memory at once.
      for (let slice; (slice = page.all(mark.time, mark.time, mark.id, BATCH)).length;) {
        const rows = [];
        for (const record of slice) {
          try {
            const row = copies.has(record.id) ? null : toRow(record, table);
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
