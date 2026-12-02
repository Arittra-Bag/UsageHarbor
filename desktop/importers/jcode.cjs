'use strict';

// Parts ported from tokscale (https://github.com/junhoyeo/tokscale), MIT License, Copyright (c) 2025 Junho Yeo.

const fs = require('node:fs');
const path = require('node:path');
const { exists, collect, extraRoots, iso, count, project, newSummary } = require('./jsonl.cjs');

const journalOf = (file) => file.replace(/\.json$/, '.journal.jsonl');

function stamp(file) {
  try {
    const stat = fs.statSync(file);
    return `${stat.size}:${stat.mtimeMs}`;
  } catch {
    return '';
  }
}

// Jcode keeps provider and model per session only, so the usage shape decides how the cache was counted (tokscale's
// rule): an Anthropic style record carries cache_creation_input_tokens and keeps reads apart from input_tokens, an
// OpenAI style one leaves that field out and counts reads inside input_tokens. Rows hold the whole prompt in input.
function toRow(message, meta, fallbackAt) {
  const usage = message?.token_usage;
  if (!usage || typeof usage !== 'object') return null;
  // Without its id a message cannot be told apart once the journal is folded into the snapshot.
  if (typeof message.id !== 'string' || !message.id) throw new Error('id');
  const reported = count(usage.input_tokens) ?? 0;
  const read = count(usage.cache_read_input_tokens) ?? 0;
  const write = count(usage.cache_creation_input_tokens) ?? 0;
  const output = count(usage.output_tokens) ?? 0;
  const reasoning = count(usage.reasoning_output_tokens);
  const split = usage.cache_creation_input_tokens != null || read > reported;
  // Jcode 1.4 stores the whole prompt of the request as prompt_tokens, which settles it without the guess.
  const prompt = count(usage.prompt_tokens);
  const input = prompt === null ? (split ? reported + read + write : reported) : Math.max(prompt, read + write);
  if (input + output + (reasoning ?? 0) === 0) return null;
  const at = iso(message.timestamp) ?? fallbackAt;
  if (!at) throw new Error('timestamp');
  return {
    source: 'jcode',
    extId: `jcode:${meta.session}:${message.id}`,
    at,
    provider: meta.provider,
    model: meta.model,
    client: 'Jcode',
    project: project(meta.cwd),
    branch: null,
    session: meta.session,
    endpoint: 'jcode',
    status: 200,
    milliseconds: count(usage.request_elapsed_ms),
    input,
    cached: read,
    cacheWrite: write,
    cacheWrite1h: 0,
    output,
    reasoning,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: null,
    agent: null,
    via: 'cli',
  };
}

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

// Reads one session: the snapshot, then the journal of messages appended since the last checkpoint. A journal line
// names the provider and model in use for its own messages, and a message it repeats replaces the snapshot's copy.
function readSession(file, skip) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const meta = {
    session: text(data.id) ?? path.basename(file, '.json'),
    provider: text(data.provider_key) ?? 'jcode',
    model: text(data.model),
    cwd: data.working_dir,
  };
  const rows = new Map();
  const add = (messages, fallbackAt) => {
    for (const message of Array.isArray(messages) ? messages : []) {
      try {
        const row = toRow(message, meta, fallbackAt);
        if (row) rows.set(row.extId, row);
      } catch {
        skip();
      }
    }
  };
  // tokscale's fallback for a message with no time of its own is the file's last change.
  const changed = (target) => iso(fs.statSync(target).mtimeMs);
  add(data.messages, changed(file));
  let journal = '';
  try {
    journal = fs.readFileSync(journalOf(file), 'utf8');
  } catch {}
  for (const line of journal.split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (text(entry.meta?.provider_key)) meta.provider = text(entry.meta.provider_key);
      if (text(entry.meta?.model)) meta.model = text(entry.meta.model);
      if (text(entry.meta?.working_dir)) meta.cwd = entry.meta.working_dir;
      add(entry.append_messages, changed(journalOf(file)));
    } catch {
      // The last line may be half written. It is read again when the journal next changes.
    }
  }
  return [...rows.values()];
}

async function importJcode({ home, env, state, commit, onProgress, only, extra }) {
  const sessions = (base) => path.join(base, 'sessions');
  const roots = [
    { dir: sessions(env?.JCODE_HOME || path.join(home, '.jcode')), account: null },
    ...extraRoots(extra, 'jcode', (base) => [sessions(base), sessions(path.join(base, '.jcode'))]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('jcode', 'Jcode', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  // A changed journal means its session is read again.
  const accounts = collect(roots, ['.json'], only?.map((file) => file.replace(/\.journal\.jsonl$/, '.json')));
  for (const file of accounts.keys()) if (!path.basename(file).startsWith('session_')) accounts.delete(file);
  let done = 0;
  for (const [file, account] of accounts) {
    done++;
    const key = `jcode:${file}`;
    summary.keys.push(key);
    summary.files++;
    // The snapshot is rewritten in place and the journal grows beside it, so both decide whether to read again.
    const seen = `${stamp(file)}|${stamp(journalOf(file))}`;
    if (state[key]?.seen === seen) continue;
    let rows;
    try {
      rows = readSession(file, () => summary.skipped++);
    } catch {
      // A snapshot that does not parse yet (mid write) keeps its old state and is tried again next run.
      summary.skipped++;
      continue;
    }
    for (const row of rows) {
      row.account = account;
      summary.rows++;
      if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
    }
    await commit({ rows, states: { [key]: { seen } }, limits: null });
    onProgress?.({ source: 'jcode', done, total: accounts.size, bytes: summary.bytes });
  }
  return summary;
}

module.exports = { importJcode };
