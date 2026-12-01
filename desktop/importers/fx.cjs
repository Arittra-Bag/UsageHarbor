'use strict';

// Parts ported from tokscale (https://github.com/junhoyeo/tokscale), MIT License, Copyright (c) 2025 Junho Yeo.
const fs = require('node:fs');
const path = require('node:path');
const { exists, collect, extraRoots, iso, count, project, newSummary, identityOf } = require('./jsonl.cjs');

const FIELDS = ['input', 'cached', 'cacheWrite', 'output', 'reasoning'];

const object = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const text = (value) => (typeof value === 'string' && value ? value : null);

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// One snapshot entry's running totals. input, cache reads and cache writes are separate buckets (tokscale fx.rs, and
// fx's own fixtures log fewer input than cache read tokens). Reasoning sits inside output.
function totalsOf(entry) {
  return {
    input: count(entry.input_tokens) ?? 0,
    cached: count(entry.cache_read_tokens) ?? 0,
    cacheWrite: count(entry.cache_write_tokens) ?? 0,
    output: count(entry.output_tokens) ?? 0,
    reasoning: count(entry.reasoning_tokens) ?? 0,
    cost: Number.isFinite(entry.total_cost) && entry.total_cost >= 0 ? entry.total_cost : null,
  };
}

// fx writes ~/.fx/sessions/<session>/usage-v2.json, a snapshot of running totals per model, rewritten in place. Each
// read adds what grew since the last one. The id names the totals it grew from, not the ones reached, so a lost state
// gives the first id again and the ledger drops it.
async function importFx({ home, env, state, commit, onProgress, only, extra }) {
  const fxHome = env.FX_HOME?.trim() ? path.resolve(env.FX_HOME.trim()) : path.join(home, '.fx');
  const sessionsOf = (base) => path.join(base, 'sessions');
  const roots = [
    { dir: sessionsOf(fxHome), account: null },
    ...extraRoots(extra, 'fx', (base) => [sessionsOf(base), sessionsOf(path.join(base, '.fx'))]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('fx', 'fx', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, [`${path.sep}usage-v2.json`, '/usage-v2.json'], only);
  let done = 0;
  for (const [file, account] of accounts) {
    done++;
    const key = `fx:${file}`;
    summary.keys.push(key);
    summary.files++;
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      summary.skipped++;
      continue;
    }
    const mark = `${identityOf(file, stat)}:${stat.size}:${stat.mtimeMs}`;
    const previous = object(state[key]);
    if (previous.mark === mark) continue;
    const data = object(readJson(file));
    const snapshot = object(data.snapshot);
    // A snapshot that does not parse yet (mid write) keeps the old state and is read again next run.
    if (!data.snapshot) {
      summary.skipped++;
      continue;
    }
    summary.bytes += stat.size;
    const dir = path.dirname(file);
    const session = text(data.session_id) ?? path.basename(dir);
    const meta = object(readJson(path.join(dir, 'session.json')));
    const at = iso(meta.updated_at_ms ?? meta.created_at_ms) ?? new Date(stat.mtimeMs).toISOString();
    const models = (Array.isArray(snapshot.models) ? snapshot.models : []).map(object)
      .map((entry) => ({ model: text(entry.model), totals: totalsOf(entry) }))
      .filter((entry) => FIELDS.some((field) => entry.totals[field] > 0));
    // Without a per model entry the session's own totals still count, under no model.
    if (!models.length) models.push({ model: null, totals: totalsOf(snapshot) });
    const before = object(previous.totals);
    const totals = {};
    const rows = [];
    for (const { model, totals: now } of models) {
      const name = model ?? '';
      totals[name] = now;
      const then = object(before[name]);
      const delta = Object.fromEntries(FIELDS.map((field) => [field, now[field] - (then[field] ?? 0)]));
      // A total that went down means the snapshot was rewritten, so its new totals become the baseline without counting.
      if (!FIELDS.every((field) => delta[field] >= 0) || !FIELDS.some((field) => delta[field] > 0)) continue;
      const cost = now.cost === null ? null : now.cost - (then.cost ?? 0);
      const slash = model?.indexOf('/') ?? -1;
      rows.push({
        source: 'fx',
        extId: `fx:${session}:${name}:${FIELDS.map((field) => then[field] ?? 0).join(':')}`,
        at,
        provider: slash > 0 ? model.slice(0, slash) : null,
        model: slash > 0 ? model.slice(slash + 1) : model,
        client: 'fx',
        project: project(meta.workspace_root),
        branch: null,
        session,
        endpoint: 'fx',
        status: 200,
        milliseconds: null,
        input: delta.input + delta.cached + delta.cacheWrite,
        cached: delta.cached,
        cacheWrite: delta.cacheWrite,
        cacheWrite1h: 0,
        output: delta.output,
        reasoning: delta.reasoning,
        speed: null,
        geo: null,
        keyHint: null,
        knownCost: cost > 0 ? cost : null,
        agent: null,
        via: null,
        seat: null,
        granularity: 'session',
        account,
      });
      summary.rows++;
      if (!summary.lastAt || at > summary.lastAt) summary.lastAt = at;
    }
    await commit({ rows, states: { [key]: { mark, totals } }, limits: null });
    onProgress?.({ source: 'fx', done, total: accounts.size, bytes: summary.bytes });
  }
  return summary;
}

module.exports = { importFx };
