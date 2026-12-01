'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { iso, count, project, newSummary, BATCH } = require('./jsonl.cjs');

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

function databasePath(home, env) {
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'opencode', 'opencode.db');
}

function toRow(record, table) {
  const data = JSON.parse(record.data);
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
  };
}

async function importOpenCode({ home, env, state, commit, onProgress }) {
  const file = databasePath(home, env);
  const summary = newSummary('opencode', 'OpenCode', [path.dirname(file)]);
  if (!fs.existsSync(file)) {
    summary.roots = [];
    return summary;
  }
  summary.found = true;
  summary.files = 1;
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
  return summary;
}

module.exports = { importOpenCode, databasePath, toRow };
