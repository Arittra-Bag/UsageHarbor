'use strict';
// Parts ported from T3 Code (https://github.com/pingdotgg/t3code), MIT License, Copyright (c) 2026 T3 Tools Inc.

const path = require('node:path');
const { exists, collect, extraRoots, importFiles, count, project, newSummary } = require('./jsonl.cjs');

// Muse Code writes <XDG_DATA_HOME or ~/.local/share>/muse/sessions/YYYY/MM/DD/<session>/session.jsonl on every system,
// with subagent runs in subagent/<id>/session.jsonl beside it. Only runtime.session records carry usage or metadata.
function wants(head) {
  const type = /"payload_type":"([^"]+)"/.exec(head)?.[1];
  return !type || type.startsWith('runtime.session');
}

const USAGE = new Set(['model_completed', 'automated_review_completed']);

function toRow(line, ctx, file) {
  const record = line.payload?.record;
  if (line.payload_type === 'runtime.session.metadata' && record) {
    ctx.project ??= project(record.workspace_root);
    // A missing or placeholder provider clears an earlier one, as tokscale's muse.rs does.
    const provider = typeof record.provider_id === 'string' ? record.provider_id.trim() : '';
    ctx.provider = provider && !['unknown', 'muse'].includes(provider.toLowerCase()) ? provider : null;
    return null;
  }
  const event = line.payload?.event;
  if (line.payload_type !== 'runtime.session' || !USAGE.has(event?.kind) || !event.usage || typeof event.usage !== 'object') return null;
  const usage = event.usage;
  // Both cache counters are subsets of input_tokens, and reasoning is a subset of output_tokens.
  const input = count(usage.input_tokens) ?? 0;
  const cached = Math.min(input, count(usage.cache_read_tokens ?? usage.cached_input_tokens ?? usage.cached_tokens) ?? 0);
  const cacheWrite = Math.min(input - cached, count(usage.cache_write_tokens) ?? 0);
  const output = count(usage.output_tokens) ?? 0;
  if (input + output === 0) return null;
  const micros = count(line.recorded_at);
  if (!micros) throw new Error('recorded_at');
  const model = typeof event.model === 'string' ? event.model : event.model?.model_id;
  const session = typeof line.stream?.id === 'string' && line.stream.id ? line.stream.id : path.basename(path.dirname(file));
  const id = line.payload.source_run_record_id ?? line.id;
  ctx.n = (ctx.n ?? 0) + 1;
  return {
    source: 'muse-code',
    // A record copied into another session keeps its source_run_record_id, so the id is not scoped to the session.
    extId: typeof id === 'string' && id ? `muse-code:${id}` : `muse-code:${session}:#${line.sequence ?? ctx.n}`,
    at: new Date(Math.trunc(micros >= 1e15 ? micros / 1000 : micros)).toISOString(),
    provider: ctx.provider || 'meta',
    model: typeof model === 'string' && model ? model : null,
    client: 'Muse Code',
    project: ctx.project ?? null,
    branch: null,
    session,
    endpoint: 'muse-code',
    status: 200,
    milliseconds: count(event.duration_ms),
    input,
    cached,
    cacheWrite,
    cacheWrite1h: 0,
    output,
    reasoning: Math.min(output, count(usage.reasoning_tokens) ?? 0),
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: null,
    agent: file.split(/[\\/]/).includes('subagent') ? 'subagent' : 'main',
  };
}

async function importMuse({ home, env, state, commit, onProgress, only, extra }) {
  const data = env?.XDG_DATA_HOME?.trim() || path.join(home, '.local', 'share');
  const roots = [
    { dir: path.join(data, 'muse', 'sessions'), account: null },
    ...extraRoots(extra, 'muse-code', (base) => [path.join(base, 'sessions'), path.join(base, 'muse', 'sessions')]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('muse-code', 'Muse Code', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, [`${path.sep}session.jsonl`, '/session.jsonl'], only);
  const source = {
    id: 'muse-code',
    keyPrefix: 'muse-code',
    wants,
    newCtx: () => ({ n: 0, project: null, provider: null }),
    onLine(line, ctx, emit, file) {
      const row = toRow(line, ctx, file);
      if (row) emit(row);
    },
  };
  await importFiles({ source, files: [...accounts.keys()], state, commit, summary, onProgress, accounts });
  return summary;
}

module.exports = { importMuse };
