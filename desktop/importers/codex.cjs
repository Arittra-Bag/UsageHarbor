'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { exists, collect, extraRoots, importFiles, iso, count, sessionProject, newSummary, limitTracker, seatHash } = require('./jsonl.cjs');
const { serverLimitTracker } = require('./server-limits.cjs');

const LINE_TYPE = /"type":"([a-z_]+)"/;
const WANTED = new Set(['session_meta', 'turn_context', 'token_usage_record']);
// session_meta originator values mapped to the front end that started the session. Any other value is kept as written.
const VIA = new Map([
  ['codex_cli_rs', 'cli'], ['codex-tui', 'cli'], ['codex_vscode', 'vscode'], ['Codex Desktop', 'desktop'], ['codex_sdk_ts', 'sdk'],
  ['T3 Code', 't3-code'], ['t3code_desktop', 't3-code'],
]);
const FIELDS = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens'];

// Lines start {"timestamp":"…",("ordinal":N,)?"type":"…", so the first "type" is the line's own.
function wants(head) {
  const type = LINE_TYPE.exec(head)?.[1];
  return WANTED.has(type) || (type === 'event_msg' && head.includes('"type":"token_count"'));
}

const text = (value) => (typeof value === 'string' && value ? value : null);

function newCtx() {
  return { session: null, cwd: null, rootCwd: null, provider: null, model: null, turns: false, mode: null, totals: null, meta: false, branch: null, agent: null, via: null, seat: null };
}

function toRow(ctx, at, extId, usage) {
  const row = {
    source: 'codex',
    extId,
    at,
    provider: ctx.provider || 'openai',
    model: ctx.model,
    client: 'Codex',
    project: sessionProject(ctx.cwd, ctx.rootCwd),
    branch: ctx.branch ?? null,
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
    agent: ctx.agent ?? null,
  };
  // The 2.0 fields are optional, so a rollout that does not carry them leaves them out.
  if (ctx.via) row.via = ctx.via;
  if (ctx.seat) row.seat = ctx.seat;
  return row;
}

function totalsOf(usage) {
  const totals = {};
  for (const field of FIELDS) totals[field] = count(usage[field]) ?? 0;
  return totals;
}

function onLine(line, ctx, emit, limits) {
  const payload = line.payload || {};
  // A read position saved before 2.3 has no rootCwd. Its calls so far all landed on the project of its saved cwd.
  if (ctx.meta && ctx.rootCwd === undefined) ctx.rootCwd = text(ctx.cwd);
  if (line.type === 'session_meta') {
    // A forked or spawned thread replays its parent's session_meta after its own. Only the first describes this file.
    if (!ctx.meta) {
      ctx.meta = true;
      ctx.branch = text(payload.git?.branch);
      // source is a string for a thread the person started and { subagent } for one Codex started. Without it the kind is unknown.
      if (payload.source == null) ctx.agent = null;
      else ctx.agent = payload.source.subagent == null ? 'main' : 'subagent';
      const originator = text(payload.originator);
      ctx.via = originator && (VIA.get(originator) ?? originator);
      // The workspace id, hashed here so the saved ctx never holds the raw id.
      ctx.seat = seatHash(payload.creator_account_id);
      ctx.session = payload.id ?? payload.session_id ?? ctx.session;
      ctx.cwd = payload.cwd ?? ctx.cwd;
      ctx.rootCwd ??= text(payload.cwd);
      ctx.provider = payload.model_provider ?? ctx.provider;
    }
    // Call ids without a response id keep the last session_meta's id, as 2.2 built them, so reading a forked rollout
    // again matches the calls it already stored. The rows still name the file's own session.
    ctx.idSession = payload.id ?? payload.session_id ?? ctx.idSession;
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
    const extId = payload.response_id || `codex:${ctx.idSession ?? ctx.session}:${payload.thread_token_usage?.total_tokens}`;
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
  emit(toRow(ctx, at, `codex:${ctx.idSession ?? ctx.session}:${totals.total_tokens}`, delta));
}

const homeDirs = (root) => [path.join(root, 'sessions'), path.join(root, 'archived_sessions')];

async function importCodex({ home, env, state, commit, onProgress, only, extra, copied }) {
  const roots = [
    ...homeDirs(path.resolve(env.CODEX_HOME || path.join(home, '.codex'))).filter(exists).map((dir) => ({ dir, account: null })),
    ...extraRoots(extra, 'codex', homeDirs),
  ];
  const summary = newSummary('codex', 'Codex', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  // Codex compresses older rollouts to .jsonl.zst, which hold most of a long-time user's history.
  const accounts = collect(roots, ['.jsonl', '.jsonl.zst'], only);
  const own = limitTracker('codex');
  const servers = serverLimitTracker();
  // An added folder's readings are kept per seat and stored as another account's, so each one ranks its own folder.
  const seats = new Map();
  const added = (account, ctx) => {
    // A rollout without an account id goes under one id per folder, so it never lands on another account's seat.
    const seat = ctx.seat ?? seatHash(`codex-folder:${account}`);
    if (!seats.has(seat)) seats.set(seat, limitTracker('codex'));
    return { offer: (value) => seats.get(seat).offer({ ...value, seat, isDefault: false, account }) };
  };
  const limits = {
    take() {
      const all = [...[own, ...seats.values()].map((tracker) => tracker.take()?.codex).filter(Boolean), ...servers.take()];
      return all.length ? { codex: all } : null;
    },
  };
  // The switch card copies a rollout to the same place under another folder, and on the way back adds the newer turns to
  // the old copy. It notes the byte ranges it wrote per file (copied: { [real path]: [[start, end]] }). Lines in those
  // ranges came from the other account, so their readings are not this folder's. A file copied from its first byte also
  // names the other account in its session_meta, so that id is not this folder's either.
  const ranges = new Map();
  const copiedOf = (file) => {
    if (!ranges.has(file)) {
      let real = null;
      try { real = fs.realpathSync(file); } catch { /* A file gone since listing has nothing noted. */ }
      const noted = real && Object.hasOwn(copied ?? {}, real) && Array.isArray(copied[real]) ? copied[real] : [];
      ranges.set(file, noted.filter((range) => Array.isArray(range) && Number.isSafeInteger(range[0]) && Number.isSafeInteger(range[1])));
    }
    return ranges.get(file);
  };
  const source = {
    id: 'codex', keyPrefix: 'codex', wants, newCtx,
    onLine: (line, ctx, emit, file, end) => {
      const noted = copiedOf(file);
      const copy = noted.some(([start]) => start === 0);
      if (copy) ctx.seat = null;
      const account = accounts.get(file);
      // The default folder's readings carry its account id too, so an added folder on the same account is one seat.
      const server = accounts.servers?.get(file);
      const tracker = server ? { offer: (value) => servers.offer(server, value) }
        : account === null ? { offer: (value) => own.offer(ctx.seat ? { ...value, seat: ctx.seat } : value) } : added(account, ctx);
      const foreign = noted.some(([start, stop]) => end > start && end <= stop);
      onLine(line, ctx, emit, foreign ? { offer: () => {} } : tracker);
      if (copy) ctx.seat = null;
    },
  };
  await importFiles({ source, files: [...accounts.keys()], state, commit, summary, onProgress, limits, accounts });
  const last = limits.take();
  if (last) await commit({ rows: [], states: {}, limits: last });
  return summary;
}

module.exports = { importCodex, wants };
