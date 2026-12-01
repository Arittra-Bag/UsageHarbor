'use strict';

// Parts ported from T3 Code (https://github.com/pingdotgg/t3code), MIT License, Copyright (c) 2026 T3 Tools Inc.

const path = require('node:path');
const { exists, collect, extraRoots, importFiles, iso, count, project, newSummary } = require('./jsonl.cjs');

// The CLI's costUsdTicks unit, per T3 Code's reader.
const TICKS_PER_DOLLAR = 10_000_000_000;

// Grok Build writes <GROK_HOME or ~/.grok>/sessions/<url-encoded cwd>/<session>/updates.jsonl, one ACP notification per
// line. Only newer builds append a turn_completed update with real usage, so older sessions give no rows.
function wants(head) {
  return head.includes('"turn_completed"') || !head.includes('"sessionUpdate"');
}

function ticks(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value / TICKS_PER_DOLLAR : null;
}

function decode(name) {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

// inputTokens includes cached reads and cache writes, reasoningTokens sits inside outputTokens. One row per model in
// modelUsage, else one row for the turn's totals.
function toRows(line, ctx, file) {
  const params = line?.params;
  const update = params?.update;
  const usage = update?.usage;
  if (update?.sessionUpdate !== 'turn_completed' || !usage || typeof usage !== 'object') return [];
  const ms = params._meta?.agentTimestampMs;
  let stamp = Number.NaN;
  if (Number.isFinite(ms)) stamp = ms;
  else if (Number.isFinite(line.timestamp)) stamp = line.timestamp > 1e12 ? line.timestamp : line.timestamp * 1000;
  const at = iso(stamp);
  if (!at) throw new Error('timestamp');
  const dir = path.dirname(file);
  const session = typeof params.sessionId === 'string' && params.sessionId ? params.sessionId : path.basename(dir);
  ctx.n = (ctx.n ?? 0) + 1;
  // Prompt ids restart when a session is resumed, so the time keeps two turns apart (T3 Code's key).
  const turn = typeof update.prompt_id === 'string' && update.prompt_id ? `${update.prompt_id}:${at}` : `#${ctx.n}`;
  const models = usage.modelUsage && typeof usage.modelUsage === 'object' ? Object.entries(usage.modelUsage).filter(([model, value]) => model && value && typeof value === 'object') : [];
  const entries = models.length ? models : [[null, usage]];
  return entries.map(([model, value]) => {
    const input = count(value.inputTokens) ?? 0;
    const cached = count(value.cachedReadTokens) ?? 0;
    const cacheWrite = count(value.cacheCreationTokens) ?? 0;
    const output = count(value.outputTokens) ?? 0;
    // shortcut: several models without their own ticks get no cost, T3 Code splits the turn's ticks by tokens if needed.
    const knownCost = ticks(value.costUsdTicks) ?? (entries.length === 1 ? ticks(usage.costUsdTicks) : null);
    return {
      source: 'grok-build',
      extId: `grok-build:${session}:${turn}:${model ?? 'turn'}`,
      at,
      provider: 'xai',
      model,
      client: 'Grok Build',
      project: project(decode(path.basename(path.dirname(dir)))),
      branch: null,
      session,
      endpoint: 'grok',
      status: 200,
      milliseconds: null,
      input,
      cached,
      cacheWrite,
      cacheWrite1h: 0,
      output,
      reasoning: Math.min(count(value.reasoningTokens) ?? 0, output),
      speed: null,
      geo: null,
      keyHint: null,
      knownCost,
      agent: null,
    };
  }).filter((row) => row.input || row.cached || row.cacheWrite || row.output);
}

async function importGrok({ home, env, state, commit, onProgress, only, extra }) {
  const sessions = (base) => path.join(base, 'sessions');
  const roots = [
    { dir: sessions(env?.GROK_HOME ? path.resolve(env.GROK_HOME) : path.join(home, '.grok')), account: null },
    ...extraRoots(extra, 'grok-build', (base) => [sessions(base), sessions(path.join(base, '.grok'))]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('grok-build', 'Grok Build', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, ['updates.jsonl'], only);
  const source = {
    id: 'grok-build',
    keyPrefix: 'grok-build',
    wants,
    newCtx: () => ({ n: 0 }),
    onLine(line, ctx, emit, file) {
      for (const row of toRows(line, ctx, file)) emit(row);
    },
  };
  await importFiles({ source, files: [...accounts.keys()], state, commit, summary, onProgress, accounts });
  return summary;
}

module.exports = { importGrok };
