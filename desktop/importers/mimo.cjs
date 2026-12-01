'use strict';

// Parts ported from tokscale (https://github.com/junhoyeo/tokscale), MIT License, Copyright (c) 2025 Junho Yeo.

const fs = require('node:fs');
const path = require('node:path');
const { exists, extraRoots, iso, count, project, newSummary, BATCH } = require('./jsonl.cjs');

// MiMo Code is an OpenCode fork: the CLI and the Xiaomi MiMo AI desktop app share mimocode.db, and each release
// channel adds a mimocode-<channel>.db beside it. A message in two of them has one id, so the extId names no file.
const DB_NAME = /^mimocode(-[A-Za-z0-9._-]+)?\.db$/;
// The cursor is time_updated like opencode.cjs where the table has it, else the rowid of a table that is only appended to.
const SQL = (by) => `SELECT id, session_id, data, ${by} AS mark, json_extract(data, '$.time.completed') IS NULL AS open FROM message
  WHERE (${by} > ? OR (${by} = ? AND id > ?)) AND json_extract(data, '$.role') = 'assistant'
  AND json_extract(data, '$.tokens') IS NOT NULL ORDER BY ${by}, id LIMIT ?`;

// Some builds write epoch seconds where OpenCode writes milliseconds.
function ms(value) {
  if (!Number.isFinite(value) || value <= 0) return null;
  return value > 1e12 ? value : value * 1000;
}

// Tokens follow OpenCode: tokens.input leaves out cache reads and writes, tokens.output leaves out reasoning.
function toRow(record, session) {
  const data = JSON.parse(record.data);
  const tokens = data.tokens;
  const created = ms(data.time?.created);
  const completed = ms(data.time?.completed);
  // An unfinished message is read again once it completes, as its time_updated moves or the rowid cursor waits on it.
  if (!tokens || typeof tokens !== 'object' || completed === null) return null;
  // A fork copies earlier messages under new ids and keeps their times, so a message older than its session is a copy.
  const born = ms(session?.time_created);
  if (born !== null && created !== null && created < born) return null;
  const at = iso(created ?? completed);
  if (!at) throw new Error('time');
  const fresh = count(tokens.input);
  const read = count(tokens.cache?.read) ?? 0;
  const write = count(tokens.cache?.write) ?? 0;
  const output = count(tokens.output);
  const reasoning = count(tokens.reasoning);
  const version = typeof session?.version === 'string' ? session.version.trim().toLowerCase() : null;
  let via = null;
  if (version !== null) via = version.startsWith('desktop-') ? 'desktop' : 'cli';
  return {
    source: 'mimo-code',
    extId: `mimo-code:${record.id}`,
    at,
    provider: typeof data.providerID === 'string' ? data.providerID : null,
    model: typeof data.modelID === 'string' ? data.modelID : null,
    client: 'MiMo Code',
    project: project(data.path?.cwd ?? session?.directory),
    branch: null,
    session: record.session_id,
    endpoint: 'mimo-code',
    status: 200,
    milliseconds: created !== null && completed >= created ? completed - created : null,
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
    via,
  };
}

function databases(home, env, extra) {
  const dirs = [
    { dir: path.join(env?.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'mimocode'), account: null },
    ...extraRoots(extra, 'mimo-code', (base) => [path.join(base, 'mimocode')]),
  ].filter((root) => exists(root.dir));
  const found = new Map();
  for (const { dir, account } of dirs) {
    // The ledger keeps the first copy of an id, so the main database goes before its channel copies.
    for (const name of fs.readdirSync(dir).sort((a, b) => (b === 'mimocode.db') - (a === 'mimocode.db') || (a < b ? -1 : 1))) {
      const file = path.join(dir, name);
      if (DB_NAME.test(name) && !found.has(file)) found.set(file, account);
    }
  }
  return { dirs, found };
}

async function importMimo({ home, env, state, commit, onProgress, only, extra }) {
  const { dirs, found } = databases(home, env, extra);
  const summary = newSummary('mimo-code', 'MiMo Code', dirs.map((root) => root.dir));
  summary.found = found.size > 0;
  for (const [file, account] of found) {
    summary.keys.push(`mimo-code:${file}:message`);
    // A quick run reads a database only when it or its write-ahead log changed.
    if (only && !only.includes(file) && !only.includes(`${file}-wal`)) continue;
    await importDatabase(file, account, { state, commit, onProgress, summary });
  }
  return summary;
}

async function importDatabase(file, account, { state, commit, onProgress, summary }) {
  summary.files++;
  const key = `mimo-code:${file}:message`;
  let db;
  let commitError = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    const sessions = new Map();
    try {
      // Older databases have no session table, or one without version and time_created.
      for (const session of db.prepare('SELECT * FROM session').iterate()) sessions.set(session.id, session);
    } catch {}
    const byTime = db.prepare('PRAGMA table_info(message)').all().some((column) => column.name === 'time_updated');
    const page = db.prepare(SQL(byTime ? 'time_updated' : 'rowid'));
    let mark = state[key] || { time: 0, id: '' };
    let hold = null;
    for (let slice; (slice = page.all(mark.time, mark.time, mark.id, BATCH)).length;) {
      const rows = [];
      for (const record of slice) {
        // A rowid never moves when a row is updated, so the saved cursor stays before the first unfinished message.
        // shortcut: a message left unfinished for good is read from again on every change, add an age limit if that shows.
        if (!byTime && record.open && !hold) hold = { time: record.mark, id: '' };
        try {
          const row = toRow(record, sessions.get(record.session_id));
          if (!row) continue;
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
        await commit({ rows, states: { [key]: hold || mark }, limits: null });
      } catch (error) {
        commitError = error;
        throw error;
      }
    }
    onProgress?.({ source: 'mimo-code', done: 1, total: 1, bytes: 0 });
  } catch {
    // A commit failure is rethrown, a read failure only marks this source as unreadable.
    if (commitError) throw commitError;
    summary.error = 'Could not read the MiMo Code database.';
  } finally {
    db?.close();
  }
}

module.exports = { importMimo };
