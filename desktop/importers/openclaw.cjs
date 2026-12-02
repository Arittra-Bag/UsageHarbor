'use strict';

// Parts ported from tokscale (https://github.com/junhoyeo/tokscale), MIT License, Copyright (c) 2025 Junho Yeo.
// Parts ported from CodeBurn (https://github.com/getagentseal/codeburn), MIT License, Copyright (c) 2026 AgentSeal.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { exists, collect, extraRoots, importFiles, iso, count, newSummary, BATCH } = require('./jsonl.cjs');

// OpenClaw and the names it shipped under before.
const HOMES = ['.openclaw', '.clawdbot', '.moltbot', '.moldbot'];
// Assistant rows OpenClaw writes as transcript bookkeeping, not model output.
const ARTIFACT_MODELS = new Set(['delivery-mirror', 'gateway-injected']);
// A compressed event and its decoded form are capped at 4 MiB upstream, so this leaves headroom.
const MAX_EVENT = 8 * 1024 * 1024;

const text = (value) => (typeof value === 'string' && value ? value : null);

// One transcript event, the same envelope in the SQLite store and the legacy JSONL. carry holds the model and provider
// that model_change events set for later messages, and a counter for events without an id.
function consume(event, carry, session, fallbackAt) {
  if (event.type === 'model_change' || (event.type === 'custom' && event.customType === 'model-snapshot')) {
    const from = event.type === 'custom' ? event.data ?? {} : event;
    carry.model = text(from.modelId) ?? carry.model;
    carry.provider = text(from.provider) ?? carry.provider;
    return null;
  }
  const msg = event.message;
  if (event.type !== 'message' || msg?.role !== 'assistant' || !msg.usage || typeof msg.usage !== 'object') return null;
  if (msg.api === 'openclaw-transcript' || (msg.provider === 'openclaw' && ARTIFACT_MODELS.has(msg.model))) return null;
  const usage = msg.usage;
  const at = iso(msg.timestamp ?? event.timestamp ?? fallbackAt);
  if (!at) throw new Error('timestamp');
  carry.model = text(msg.model) ?? carry.model;
  carry.provider = text(msg.provider) ?? carry.provider;
  const fresh = count(usage.input);
  const read = count(usage.cacheRead) ?? 0;
  const write = count(usage.cacheWrite) ?? 0;
  const output = count(usage.output);
  const cost = usage.cost?.total;
  carry.n = (carry.n ?? 0) + 1;
  // Keyed by the event itself, not the session, so the store and JSONL copies of a migrated event and the copies a
  // /fork writes under a new session id all collapse to one (tokscale's rule).
  const id = text(event.id) ? `${event.id}:${msg.timestamp ?? ''}:${fresh ?? 0}:${output ?? 0}` : `${session}:#${carry.n}`;
  return {
    source: 'openclaw',
    extId: `openclaw:${id}`,
    at,
    provider: carry.provider,
    model: carry.model,
    client: 'OpenClaw',
    project: null,
    branch: null,
    session,
    endpoint: 'openclaw',
    status: 200,
    milliseconds: null,
    input: fresh === null ? null : fresh + read + write,
    cached: read,
    cacheWrite: write,
    cacheWrite1h: 0,
    // reasoningTokens is already inside output.
    output,
    reasoning: count(usage.reasoningTokens),
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: Number.isFinite(cost) && cost > 0 ? cost : null,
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

function databases(roots) {
  const found = [];
  for (const { dir, account } of roots) {
    let agents = [];
    try {
      agents = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch {}
    for (const agent of agents) {
      const file = path.join(dir, agent, 'agent', 'openclaw-agent.sqlite');
      if (isFile(file) && !found.some((db) => db.file === file)) found.push({ file, account });
    }
  }
  return found;
}

function decode(row) {
  if (typeof row.event_json === 'string') return row.event_json;
  if (!(row.event_zstd instanceof Uint8Array) || typeof zlib.zstdDecompressSync !== 'function') return null;
  return zlib.zstdDecompressSync(row.event_zstd, { maxOutputLength: MAX_EVENT }).toString('utf8');
}

// Reads each session's new events past its saved seq. The state keeps, per session, the last seq and the carried
// model. Returns that map, or the saved one when the store could not be read.
async function importDatabase({ file, account }, { state, commit, onProgress, summary }) {
  summary.files++;
  const key = `openclaw:${file}`;
  summary.keys.push(key);
  const sessions = structuredClone(state[key] || {});
  let db;
  let commitError = null;
  let rows = [];
  const flush = async () => {
    const batch = { rows, states: { [key]: structuredClone(sessions) }, limits: null };
    rows = [];
    try {
      await commit(batch);
    } catch (error) {
      commitError = error;
      throw error;
    }
  };
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    const columns = new Set(db.prepare('PRAGMA table_info(transcript_events)').all().map((column) => column.name));
    // A store without transcript_events is not an agent store.
    if (!columns.size) return sessions;
    const page = db.prepare(`SELECT seq, event_json${columns.has('event_zstd') ? ', event_zstd' : ''}, created_at FROM transcript_events
      WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?`);
    const tips = db.prepare('SELECT session_id, MAX(seq) AS last FROM transcript_events GROUP BY session_id').all();
    for (const { session_id: session, last } of tips) {
      if (typeof session !== 'string' || !session) continue;
      const carry = (sessions[session] ??= { seq: -1, model: null, provider: null, n: 0 });
      if (last <= carry.seq) continue;
      for (let slice = page.all(session, carry.seq, BATCH); slice.length; slice = page.all(session, carry.seq, BATCH)) {
        for (const record of slice) {
          carry.seq = Number(record.seq);
          try {
            const payload = decode(record);
            if (payload === null) throw new Error('payload');
            const row = consume(JSON.parse(payload), carry, session, Number(record.created_at));
            if (!row) continue;
            row.account = account;
            rows.push(row);
            summary.rows++;
            if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
          } catch {
            summary.skipped++;
          }
        }
        if (rows.length >= BATCH) await flush();
        if (slice.length < BATCH) break;
      }
    }
    await flush();
    onProgress?.({ source: 'openclaw', done: 1, total: 1, bytes: 0 });
  } catch {
    // A commit failure is rethrown, a read failure only marks this source as unreadable.
    if (commitError) throw commitError;
    summary.error = 'Could not read the OpenClaw database.';
    return state[key] || {};
  } finally {
    db?.close();
  }
  return sessions;
}

async function importOpenClaw({ home, state, commit, onProgress, only, extra }) {
  const agents = (base) => path.join(base, 'agents');
  const roots = [
    ...HOMES.map((name) => ({ dir: agents(path.join(home, name)), account: null })),
    ...extraRoots(extra, 'openclaw', (base) => [agents(base), agents(path.join(base, '.openclaw'))]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('openclaw', 'OpenClaw', roots.map((root) => root.dir));
  summary.found = roots.length > 0;

  // Sessions already in a store are read from there only, so their legacy JSONL is left alone.
  const stored = new Set();
  for (const db of databases(roots)) {
    // A quick run reads a store only when it or its write-ahead log changed.
    const fresh = !only || only.includes(db.file) || only.includes(`${db.file}-wal`);
    const sessions = fresh ? await importDatabase(db, { state, commit, onProgress, summary }) : state[`openclaw:${db.file}`] || {};
    for (const session of Object.keys(sessions)) stored.add(session);
  }

  // Legacy transcripts sit at <agents>/<agent>/sessions/<session>.jsonl.
  const accounts = collect(roots, ['.jsonl'], only);
  for (const file of accounts.keys()) {
    const parts = path.relative(roots.find((root) => file.startsWith(root.dir + path.sep)).dir, file).split(path.sep);
    if (parts.length !== 3 || parts[1] !== 'sessions' || stored.has(path.basename(file, '.jsonl'))) accounts.delete(file);
  }
  const source = {
    id: 'openclaw',
    keyPrefix: 'openclaw',
    wants: () => true,
    newCtx: () => ({ session: null, model: null, provider: null, n: 0 }),
    onLine(line, ctx, emit, file) {
      if (line.type === 'session' && text(line.id)) ctx.session = line.id;
      const row = consume(line, ctx, ctx.session ?? path.basename(file, '.jsonl'));
      if (row) emit(row);
    },
  };
  await importFiles({ source, files: [...accounts.keys()], state, commit, summary, onProgress, accounts });
  return summary;
}

module.exports = { importOpenClaw };
