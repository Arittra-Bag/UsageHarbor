'use strict';
// Parts ported from CodeBurn (https://github.com/getagentseal/codeburn), MIT License, Copyright (c) 2026 AgentSeal.

const fs = require('node:fs');
const path = require('node:path');
const { count, newSummary } = require('./jsonl.cjs');

// Each conversation row holds its whole context as JSON and is rewritten as it grows, so a changed conversation is read
// again whole and the ledger's extId keeps its earlier calls from counting twice. Contexts can be large, hence few per page.
const PAGE = 50;
const STAMP = 'COALESCE(updated_at, created_at)';
const SQL = `SELECT conversation_id, context, ${STAMP} AS stamp FROM conversations
  WHERE context IS NOT NULL AND (${STAMP} > ? OR (${STAMP} = ? AND conversation_id > ?))
  ORDER BY ${STAMP}, conversation_id LIMIT ?`;

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

// Forge keeps .forge.db in $FORGE_CONFIG, else a legacy ~/forge when that exists, else ~/.forge. Every one present is
// read, plus one per extra folder (a base folder, its .forge folder, or the .db itself).
function databases(home, env, extra) {
  const found = [env?.FORGE_CONFIG, path.join(home, 'forge'), path.join(home, '.forge')]
    .filter(Boolean).map((dir) => ({ file: path.join(path.resolve(dir), '.forge.db'), account: null }));
  for (const root of extra || []) {
    if (root?.source !== 'forge' || typeof root.path !== 'string' || !root.path) continue;
    const base = path.resolve(root.path);
    const file = [path.join(base, '.forge.db'), path.join(base, '.forge', '.forge.db'), base].find(isFile);
    if (file) found.push({ file, account: typeof root.label === 'string' ? root.label : null });
  }
  return found.filter((db, index) => isFile(db.file) && found.findIndex((other) => other.file === db.file) === index);
}

// SQLite CURRENT_TIMESTAMP text is UTC without a zone mark.
function stampIso(value) {
  if (typeof value !== 'string') return null;
  const time = Date.parse(/(?:[zZ]|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

// Token counts are { actual: n } or an estimate { approx: n }. Only real counts are used.
const actual = (value) => count(value?.actual);

// Messages carry no time or id. A call is keyed by its first tool call id, else by its token counts and how often that
// key repeated, which survives compaction dropping earlier messages better than the message index would.
// shortcut: every call takes the conversation's last update time, so a first import dates old calls late. Later runs
// see new calls close to when they happen and the ledger keeps the first time it stored.
function toRows(record, emit) {
  const at = stampIso(record.stamp);
  const messages = JSON.parse(record.context)?.messages;
  if (!at || !Array.isArray(messages)) throw new Error('context');
  const seen = new Map();
  for (const entry of messages) {
    const text = entry?.message?.text;
    if (typeof text?.role !== 'string' || text.role.toLowerCase() !== 'assistant' || !entry.usage) continue;
    const input = actual(entry.usage.prompt_tokens);
    const output = actual(entry.usage.completion_tokens);
    if (!input && !output) continue;
    const cached = actual(entry.usage.cached_tokens) ?? 0;
    const model = typeof text.model === 'string' && text.model ? text.model : null;
    const call = Array.isArray(text.tool_calls) ? text.tool_calls.find((c) => typeof c?.call_id === 'string' && c.call_id)?.call_id : null;
    let key = call;
    if (!key) {
      const base = `${model}:${input}:${output}:${cached}`;
      seen.set(base, (seen.get(base) ?? 0) + 1);
      key = `${base}:${seen.get(base)}`;
    }
    emit({
      source: 'forge',
      extId: `forge:${record.conversation_id}:${key}`,
      at,
      provider: null,
      model,
      client: 'Forge',
      project: null,
      branch: null,
      session: record.conversation_id,
      endpoint: 'forge',
      status: 200,
      milliseconds: null,
      // prompt_tokens already include cached_tokens.
      input,
      cached,
      cacheWrite: 0,
      cacheWrite1h: 0,
      output,
      reasoning: null,
      speed: null,
      geo: null,
      keyHint: null,
      knownCost: null,
      agent: null,
    });
  }
}

async function importForge({ home, env, state, commit, onProgress, only, extra }) {
  let dbs = databases(home, env, extra);
  const summary = newSummary('forge', 'Forge', dbs.map((db) => path.dirname(db.file)));
  summary.found = dbs.length > 0;
  // A quick run reads a database only when it or its write-ahead log changed.
  if (only) dbs = dbs.filter((db) => only.includes(db.file) || only.includes(`${db.file}-wal`));
  // One database at a time on purpose, so memory stays flat and commits land in order.
  for (const db of dbs) await importDatabase(db, { state, commit, onProgress, summary });
  return summary;
}

async function importDatabase({ file, account }, { state, commit, onProgress, summary }) {
  summary.files++;
  const key = `forge:${file}`;
  summary.keys.push(key);
  let db;
  let commitError = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    let mark = state[key] || { time: '', id: '' };
    const page = db.prepare(SQL);
    for (let slice = page.all(mark.time, mark.time, mark.id, PAGE); slice.length; slice = page.all(mark.time, mark.time, mark.id, PAGE)) {
      const rows = [];
      const emit = (row) => {
        row.account = account;
        rows.push(row);
        if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
      };
      for (const record of slice) {
        try {
          toRows(record, emit);
        } catch {
          summary.skipped++;
        }
      }
      const last = slice.at(-1);
      mark = { time: last.stamp, id: last.conversation_id };
      summary.rows += rows.length;
      try {
        await commit({ rows, states: { [key]: mark }, limits: null });
      } catch (error) {
        commitError = error;
        throw error;
      }
    }
    onProgress?.({ source: 'forge', done: 1, total: 1, bytes: 0 });
  } catch {
    // A commit failure is rethrown, a read failure only marks this source as unreadable.
    if (commitError) throw commitError;
    summary.error = 'Could not read the Forge database.';
  } finally {
    db?.close();
  }
}

module.exports = { importForge };
