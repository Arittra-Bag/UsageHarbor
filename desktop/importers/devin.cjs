'use strict';
// Parts ported from CodeBurn (https://github.com/getagentseal/codeburn), MIT License, Copyright (c) 2026 AgentSeal.
// Parts ported from tokscale (https://github.com/junhoyeo/tokscale), MIT License, Copyright (c) 2025 Junho Yeo.

const fs = require('node:fs');
const path = require('node:path');
const { extraRoots, iso, count, project, newSummary, identityOf, BATCH } = require('./jsonl.cjs');

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
// The store keeps times as Unix seconds, newer fields as milliseconds or ISO text.
const time = (value) => iso(typeof value === 'number' && value < 1e10 ? value * 1000 : value);

// One assistant node of message_nodes is one model request. metrics.input_tokens already leaves out cache reads.
function toRow(record) {
  const metadata = JSON.parse(record.metadata);
  const metrics = metadata?.metrics;
  const input = count(metrics?.input_tokens);
  const output = count(metrics?.output_tokens);
  const cached = count(metrics?.cache_read_tokens) ?? 0;
  const cacheWrite = count(metrics?.cache_creation_tokens) ?? 0;
  if (!((input ?? 0) + (output ?? 0) + cached + cacheWrite)) return null;
  // metadata.created_at is the call time. The row's own created_at is when the finished message was written.
  const at = time(metadata.created_at) ?? time(record.created_at);
  if (!at) throw new Error('created_at');
  const session = String(record.session_id);
  const request = text(metadata.request_id);
  // "adaptive" and the Fusion profiles ("fusion-...") are routing modes of the session, not models (tokscale devin.rs).
  const fallback = text(record.session_model);
  return {
    source: 'devin-cli',
    // A retry is stored as a sibling node with the same request id and the same numbers.
    extId: `devin-cli:${session}:${request ?? 'row:' + record.row_id}`,
    at,
    provider: 'devin',
    model: text(metadata.generation_model) ?? (/^(adaptive|fusion(-.*)?)$/i.test(fallback ?? '') ? null : fallback),
    client: 'Devin CLI',
    project: project(record.working_directory),
    branch: null,
    session,
    endpoint: 'devin',
    status: 200,
    milliseconds: count(metrics.total_time_ms),
    input: input === null ? null : input + cached + cacheWrite,
    cached,
    cacheWrite,
    cacheWrite1h: 0,
    output,
    reasoning: null,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: null,
    agent: null,
    via: 'cli',
    seat: null,
  };
}

async function importStore({ file, account }, { state, commit, summary }) {
  let db;
  let commitError = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((entry) => entry.name));
    // A store from before message_nodes holds no usage.
    if (!tables.has('message_nodes')) return;
    const key = `devin-cli:${file}:message_nodes`;
    summary.keys.push(key);
    summary.files++;
    const identity = identityOf(file, fs.statSync(file));
    const top = db.prepare('SELECT max(row_id) AS top FROM message_nodes').get().top ?? 0;
    // A replaced store numbers its rows again, so it is read from the start. Ids keep stored calls from counting twice.
    // shortcut: a node changed in place after it was read is not read again, reread the whole store if Devin starts doing that.
    const saved = state[key];
    let mark = saved?.identity === identity && Number.isSafeInteger(saved.id) && saved.id <= top ? saved.id : 0;
    const save = (rows) => Promise.resolve(commit({ rows, states: { [key]: { id: mark, identity } }, limits: null })).catch((error) => {
      commitError = error;
      throw error;
    });
    const join = tables.has('sessions');
    // Only the metadata object leaves SQLite, so message text and tool output never reach this process.
    const page = db.prepare(`SELECT m.row_id, m.session_id, m.created_at, json_extract(m.chat_message, '$.metadata') AS metadata,
      ${join ? 's.model' : 'NULL'} AS session_model, ${join ? 's.working_directory' : 'NULL'} AS working_directory
      FROM message_nodes m ${join ? 'LEFT JOIN sessions s ON s.id = m.session_id' : ''}
      WHERE m.row_id > ? AND m.row_id <= ?
        AND CASE WHEN json_valid(m.chat_message) THEN json_extract(m.chat_message, '$.role') END = 'assistant'
        AND json_type(m.chat_message, '$.metadata') = 'object'
      ORDER BY m.row_id LIMIT ?`);
    const seen = new Set();
    for (let slice = page.all(mark, top, BATCH); slice.length; slice = page.all(mark, top, BATCH)) {
      const rows = [];
      for (const record of slice) {
        try {
          const entry = toRow(record);
          if (!entry || seen.has(entry.extId)) continue;
          seen.add(entry.extId);
          entry.account = account;
          rows.push(entry);
          if (!summary.lastAt || entry.at > summary.lastAt) summary.lastAt = entry.at;
        } catch {
          summary.skipped++;
        }
      }
      mark = Number(slice.at(-1).row_id);
      summary.rows += rows.length;
      await save(rows);
    }
    if (mark !== top || saved?.id !== top || saved?.identity !== identity) {
      mark = top;
      await save([]);
    }
  } catch {
    // A commit failure is rethrown, a read failure only marks this source as unreadable.
    if (commitError) throw commitError;
    summary.error = 'Could not read the Devin CLI session store.';
  } finally {
    db?.close();
  }
}

async function importDevin({ home, env, platform, state, commit, only, extra }) {
  const cli = (base) => path.join(base, 'devin', 'cli');
  const dirs = [
    // Windows keeps it under %APPDATA%\devin\cli: https://docs.devin.ai/federal/air-gapped/on-disk-formats (one third-party guide says ~/.local/share, still read below).
    ...(platform === 'win32' ? [{ dir: cli(env?.APPDATA || path.join(home, 'AppData', 'Roaming')), account: null }] : []),
    { dir: cli(env?.XDG_DATA_HOME || path.join(home, '.local', 'share')), account: null },
    ...extraRoots(extra, 'devin-cli', (base) => [cli(path.join(base, '.local', 'share')), cli(base)]),
  ];
  const found = dirs.map((entry) => ({ file: path.join(entry.dir, 'sessions.db'), account: entry.account })).filter((store) => fs.existsSync(store.file));
  const summary = newSummary('devin-cli', 'Devin CLI', found.map((store) => store.file));
  summary.found = found.length > 0;
  const seen = new Set();
  for (const store of found) {
    if (seen.has(store.file) || (only && !only.includes(store.file) && !only.includes(`${store.file}-wal`))) continue;
    seen.add(store.file);
    await importStore(store, { state, commit, summary });
  }
  return summary;
}

module.exports = { importDevin };
