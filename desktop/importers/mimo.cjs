'use strict';

// Parts ported from tokscale (https://github.com/junhoyeo/tokscale), MIT License, Copyright (c) 2025 Junho Yeo.

const fs = require('node:fs');
const path = require('node:path');
const { exists, extraRoots, iso, count, project, newSummary, BATCH } = require('./jsonl.cjs');

// MiMo Code is an OpenCode fork: the CLI and the Xiaomi MiMo AI desktop app share mimocode.db, and each release
// channel adds a mimocode-<channel>.db beside it. A message in two of them has one id, so the extId names no file.
const DB_NAME = /^mimocode(-[A-Za-z0-9._-]+)?\.db$/;
const SQL = `SELECT id, session_id, data FROM message
  WHERE json_extract(data, '$.role') = 'assistant' AND json_extract(data, '$.tokens') IS NOT NULL`;

// Some builds write epoch seconds where OpenCode writes milliseconds.
function ms(value) {
  if (!Number.isFinite(value) || value <= 0) return null;
  return value > 1e12 ? value : value * 1000;
}

function stamp(file) {
  try {
    const stat = fs.statSync(file);
    return `${stat.size}:${stat.mtimeMs}`;
  } catch {
    return '';
  }
}

// Tokens follow OpenCode: tokens.input leaves out cache reads and writes, tokens.output leaves out reasoning.
function toRow(record, session) {
  const data = JSON.parse(record.data);
  const tokens = data.tokens;
  const created = ms(data.time?.created);
  const completed = ms(data.time?.completed);
  // An unfinished message is read again once it completes, because the whole file is read on every change.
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
    summary.keys.push(`mimo-code:${file}`);
    // A quick run reads a database only when it or its write-ahead log changed.
    if (only && !only.includes(file) && !only.includes(`${file}-wal`)) continue;
    await importDatabase(file, account, { state, commit, onProgress, summary });
  }
  return summary;
}

// shortcut: a changed database is read whole and the ledger drops the ids it already has. Add a cursor like
// opencode.cjs once MiMo's message.time_updated column is confirmed.
async function importDatabase(file, account, { state, commit, onProgress, summary }) {
  summary.files++;
  const key = `mimo-code:${file}`;
  const seen = `${stamp(file)}|${stamp(file + '-wal')}`;
  if (state[key]?.seen === seen) return;
  let db;
  let commitError = null;
  const send = (rows, states) => Promise.resolve(commit({ rows, states, limits: null })).catch((error) => {
    commitError = error;
    throw error;
  });
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    const sessions = new Map();
    try {
      // Older databases have no session table, or one without version and time_created.
      for (const session of db.prepare('SELECT * FROM session').iterate()) sessions.set(session.id, session);
    } catch {}
    let rows = [];
    for (const record of db.prepare(SQL).iterate()) {
      try {
        const row = toRow(record, sessions.get(record.session_id));
        if (!row) continue;
        row.account = account;
        rows.push(row);
        summary.rows++;
        if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
      } catch {
        summary.skipped++;
      }
      if (rows.length >= BATCH) {
        await send(rows, {});
        rows = [];
      }
    }
    await send(rows, { [key]: { seen } });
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
