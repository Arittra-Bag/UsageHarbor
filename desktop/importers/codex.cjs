'use strict';

const path = require('node:path');
const { listFiles, exists, importFiles, iso, count, project, newSummary } = require('./jsonl.cjs');

const LINE_TYPE = /"type":"([a-z_]+)"/;
const WANTED = new Set(['session_meta', 'turn_context', 'token_usage_record']);
const FIELDS = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens'];

// Lines start {"timestamp":"…",("ordinal":N,)?"type":"…", so the first "type" is the line's own.
function wants(head) {
  const type = LINE_TYPE.exec(head)?.[1];
  return WANTED.has(type) || (type === 'event_msg' && head.includes('"type":"token_count"'));
}

function newCtx() {
  return { session: null, cwd: null, provider: null, model: null, turns: false, mode: null, totals: null };
}

function toRow(ctx, at, extId, usage) {
  return {
    source: 'codex',
    extId,
    at,
    provider: ctx.provider || 'openai',
    model: ctx.model,
    client: 'Codex',
    project: project(ctx.cwd),
    branch: null,
    session: ctx.session,
    endpoint: 'codex',
    status: 200,
    milliseconds: null,
    input: count(usage.input_tokens),
    cached: count(usage.cached_input_tokens) ?? 0,
    cacheWrite: count(usage.cache_write_input_tokens) ?? 0,
    cacheWrite1h: 0,
    output: count(usage.output_tokens),
    reasoning: count(usage.reasoning_output_tokens),
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: null,
  };
}

function totalsOf(usage) {
  const totals = {};
  for (const field of FIELDS) totals[field] = count(usage[field]) ?? 0;
  return totals;
}

function onLine(line, ctx, emit, limits) {
  const payload = line.payload || {};
  if (line.type === 'session_meta') {
    ctx.session = payload.id ?? payload.session_id ?? ctx.session;
    ctx.cwd = payload.cwd ?? ctx.cwd;
    ctx.provider = payload.model_provider ?? ctx.provider;
    return;
  }
  if (line.type === 'turn_context') {
    ctx.turns = true;
    if (typeof payload.model === 'string') ctx.model = payload.model;
    if (typeof payload.cwd === 'string') ctx.cwd = payload.cwd;
    return;
  }
  const at = iso(line.timestamp);
  if (!at) throw new Error('timestamp');
  if (line.type === 'token_usage_record') {
    // Once a file has records, they are the usage. A file that started with token_count lines switches here.
    ctx.mode = 'record';
    if (!payload.usage) return;
    const extId = payload.response_id || `codex:${ctx.session}:${payload.thread_token_usage?.total_tokens}`;
    emit(toRow(ctx, at, extId, payload.usage));
    return;
  }
  if (line.type !== 'event_msg' || payload.type !== 'token_count') return;
  const limit = payload.rate_limits;
  if (limit?.primary) limits.offer({ at, primary: limit.primary, secondary: limit.secondary ?? null, plan: limit.plan_type ?? null });
  const usage = payload.info?.total_token_usage;
  if (!usage) return;
  const previous = ctx.totals;
  const totals = totalsOf(usage);
  ctx.totals = totals;
  if (ctx.mode === 'record') return;
  // Forked, resumed and subagent threads open with a token_count carrying the parent's totals before their
  // first turn. The parent's own file already counted them.
  if (!ctx.turns) return;
  if (previous && totals.total_tokens <= previous.total_tokens) return;
  ctx.mode = 'count';
  const delta = {};
  for (const field of FIELDS) delta[field] = Math.max(0, totals[field] - (previous?.[field] ?? 0));
  emit(toRow(ctx, at, `codex:${ctx.session}:${totals.total_tokens}`, delta));
}

// Keeps the newest rate limits seen this run and hands them to the next commit once.
function limitTracker() {
  let newest = null;
  let fresh = false;
  return {
    offer(value) {
      if (!newest || value.at >= newest.at) {
        newest = value;
        fresh = true;
      }
    },
    take() {
      if (!fresh) return null;
      fresh = false;
      return { codex: newest };
    },
  };
}

async function importCodex({ home, env, state, commit, onProgress }) {
  const root = path.resolve(env.CODEX_HOME || path.join(home, '.codex'));
  const dirs = [path.join(root, 'sessions'), path.join(root, 'archived_sessions')].filter(exists);
  const summary = newSummary('codex', 'Codex', dirs);
  summary.found = dirs.length > 0;
  // Codex compresses older rollouts to .jsonl.zst, which hold most of a long-time user's history.
  const files = dirs.flatMap((dir) => listFiles(dir, ['.jsonl', '.jsonl.zst']));
  const limits = limitTracker();
  const source = { id: 'codex', keyPrefix: 'codex', wants, newCtx, onLine: (line, ctx, emit) => onLine(line, ctx, emit, limits) };
  await importFiles({ source, files, state, commit, summary, onProgress, limits });
  const last = limits.take();
  if (last) await commit({ rows: [], states: {}, limits: last });
  return summary;
}

module.exports = { importCodex, wants };
