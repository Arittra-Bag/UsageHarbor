'use strict';

// Parts ported from CodeBurn (https://github.com/getagentseal/codeburn), MIT License, Copyright (c) 2026 AgentSeal.
const fs = require('node:fs');
const path = require('node:path');
const { exists, extraRoots, inside, iso, count, project, newSummary } = require('./jsonl.cjs');

// Vibe's built-in model, run when neither the session nor config.toml names one.
const DEFAULT_MODEL = 'mistral-medium-3.5';
const STORE = 'mistral.vibe.unified-session-store/v1';
const FIELDS = ['input', 'cached', 'output'];

const object = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const text = (value) => (typeof value === 'string' && value ? value : null);

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function dirsIn(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name)).sort();
  } catch {
    return [];
  }
}

// Size and mtime of the files a session's totals come from, so an unchanged session is not parsed again.
function markOf(files) {
  return files.map((file) => {
    try {
      const stat = fs.statSync(file);
      return `${path.basename(file)}:${stat.size}:${stat.mtimeMs}`;
    } catch {
      return '-';
    }
  }).join('|');
}

// An unpinned session runs config.toml's top-level active_model. Read line by line, since a multiline regex
// over an untrusted file can backtrack for minutes.
function configuredModel(root) {
  try {
    for (const raw of fs.readFileSync(path.join(root, '..', '..', 'config.toml'), 'utf8').split('\n')) {
      const line = raw.trimStart();
      if (line.startsWith('[')) break;
      const model = /^active_model\s*=\s*["']([^"']+)["']/.exec(line)?.[1];
      if (model) return model;
    }
  } catch {
    // No readable config.toml means Vibe's built-in model.
  }
  return DEFAULT_MODEL;
}

// Vibe before 2.25: <session>/meta.json holds running totals in stats, with no cache split. Subagents sit in agents/.
function legacy(dir, agent) {
  return {
    dir,
    files: () => [path.join(dir, 'meta.json')],
    read() {
      const meta = object(readJson(path.join(dir, 'meta.json')));
      const stats = object(meta.stats);
      const cost = Number.isFinite(stats.session_cost) && stats.session_cost >= 0 ? stats.session_cost : null;
      return {
        session: text(meta.session_id) ?? path.basename(dir),
        model: text(object(meta.config).active_model),
        cwd: object(meta.environment).working_directory,
        at: iso(meta.end_time ?? meta.start_time),
        agent,
        totals: { input: count(stats.session_prompt_tokens) ?? 0, cached: 0, output: count(stats.session_completion_tokens) ?? 0, cost },
      };
    },
  };
}

const segmentsOf = (dir) => {
  const journal = path.join(dir, 'journal');
  try {
    return fs.readdirSync(journal).filter((name) => /^\d{16}\.jsonl$/.test(name)).sort().map((name) => path.join(journal, name));
  } catch {
    return [];
  }
};

// Every copy of the session state the journal segments hold, in order.
function journalStates(dir) {
  const states = [];
  for (const file of segmentsOf(dir)) {
    let lines;
    try {
      lines = fs.readFileSync(file, 'utf8').split('\n');
    } catch {
      continue;
    }
    for (const line of lines) {
      let record;
      try {
        record = object(JSON.parse(line));
      } catch {
        continue;
      }
      const payload = object(record.payload);
      if (record.type === 'projection_advanced') states.push(payload.snapshot);
      else if (record.type === 'projection_delta' && Array.isArray(payload.delta)) {
        for (const op of payload.delta) if (object(op).op === 'set_envelope') states.push(op.state);
      }
    }
  }
  return states;
}

// Vibe 2.25 and newer: unified/<session>/. CURRENT names the committed generation, whose projection holds running
// totals, and the journal holds newer copies of them. inputTokens includes cachedInputTokens.
function unified(dir) {
  return {
    dir,
    files: () => [path.join(dir, 'CURRENT'), ...segmentsOf(dir)],
    read() {
      const current = object(readJson(path.join(dir, 'CURRENT')));
      // The generation names a folder, so only Vibe's own 16 digit form is followed.
      if (current.store_format !== STORE || !/^\d{16}$/.test(current.generation)) return null;
      const generation = path.join(dir, 'generations', current.generation);
      let best = null;
      const offer = (state) => {
        const session = object(object(state).session);
        const usage = object(session.tokenUsage);
        const input = count(usage.inputTokens);
        if (input === null) return;
        const point = { input, cached: Math.min(input, count(usage.cachedInputTokens) ?? 0), output: count(usage.outputTokens) ?? 0, session };
        // Totals only grow, so a replayed or stale copy never lowers them. contextUsage is the window, not spend.
        if (!best || FIELDS.every((field) => point[field] >= best[field])) best = point;
      };
      offer(object(readJson(path.join(generation, 'projection-state.json'))).snapshot);
      for (const snapshot of journalStates(dir)) offer(snapshot);
      if (!best) return null;
      const runtime = object(object(readJson(path.join(generation, 'runtime-state.json'))).session_metadata);
      const meta = object(readJson(path.join(dir, 'meta.json')));
      return {
        session: text(current.session_id) ?? path.basename(dir),
        model: text(runtime.active_model) ?? text(object(meta.config).active_model),
        cwd: text(runtime.cwd) ?? object(meta.environment).working_directory,
        at: iso(best.session.updatedAt) ?? iso(meta.end_time ?? meta.start_time),
        agent: text(best.session.parentSessionId) || text(runtime.parent_session_id) ? 'subagent' : 'main',
        totals: { input: best.input, cached: best.cached, output: best.output, cost: null },
      };
    },
  };
}

function sessionsIn(root) {
  const found = [];
  for (const dir of dirsIn(root)) {
    if (path.basename(dir) === 'unified') {
      for (const sub of dirsIn(dir)) if (fs.existsSync(path.join(sub, 'CURRENT'))) found.push(unified(sub));
      continue;
    }
    if (fs.existsSync(path.join(dir, 'meta.json'))) found.push(legacy(dir, 'main'));
    for (const sub of dirsIn(path.join(dir, 'agents'))) if (fs.existsSync(path.join(sub, 'meta.json'))) found.push(legacy(sub, 'subagent'));
  }
  return found;
}

// Vibe keeps running totals per session, so each read adds what grew since the last one. The id names the totals it
// grew from, not the ones reached, so a lost read position gives the first id again and the ledger drops it.
async function importMistralVibe({ home, env, state, commit, onProgress, only, extra }) {
  const vibeHome = env.VIBE_HOME ? path.resolve(env.VIBE_HOME.replace(/^~(?=$|[\\/])/, home)) : path.join(home, '.vibe');
  const logs = (base) => path.join(base, 'logs', 'session');
  const roots = [
    { dir: logs(vibeHome), account: null },
    ...extraRoots(extra, 'mistral-vibe', (base) => [logs(base), logs(path.join(base, '.vibe'))]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('mistral-vibe', 'Mistral Vibe', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const sessions = new Map();
  for (const root of roots) {
    const model = configuredModel(root.dir);
    for (const session of sessionsIn(root.dir)) if (!sessions.has(session.dir)) sessions.set(session.dir, { ...session, account: root.account, model });
  }
  let done = 0;
  for (const session of sessions.values()) {
    done++;
    const key = `mistral-vibe:${session.dir}`;
    summary.keys.push(key);
    if (only && !only.some((file) => inside(session.dir, file))) continue;
    summary.files++;
    const files = session.files();
    const mark = markOf(files);
    const previous = object(state[key]);
    if (previous.mark === mark) continue;
    let info;
    try {
      info = session.read();
    } catch {
      info = null;
    }
    if (!info) {
      summary.skipped++;
      continue;
    }
    const { totals } = info;
    const before = object(previous.totals);
    const delta = Object.fromEntries(FIELDS.map((field) => [field, totals[field] - (before[field] ?? 0)]));
    const rows = [];
    // A total that went down means the session was rewritten, so its new totals become the baseline without counting.
    if (FIELDS.every((field) => delta[field] >= 0) && FIELDS.some((field) => delta[field] > 0)) {
      const cost = totals.cost === null ? null : totals.cost - (before.cost ?? 0);
      rows.push({
        source: 'mistral-vibe',
        extId: `mistral-vibe:${info.session}:${FIELDS.map((field) => before[field] ?? 0).join(':')}`,
        at: info.at ?? new Date(fs.statSync(files[0]).mtimeMs).toISOString(),
        provider: 'mistral',
        model: info.model ?? session.model,
        client: 'Mistral Vibe',
        project: project(info.cwd),
        branch: null,
        session: info.session,
        endpoint: 'mistral-vibe',
        status: 200,
        milliseconds: null,
        input: delta.input,
        cached: delta.cached,
        cacheWrite: 0,
        cacheWrite1h: 0,
        output: delta.output,
        reasoning: null,
        speed: null,
        geo: null,
        keyHint: null,
        knownCost: cost > 0 ? cost : null,
        agent: info.agent,
        via: null,
        seat: null,
        granularity: 'session',
        account: session.account,
      });
      summary.rows++;
      if (!summary.lastAt || rows[0].at > summary.lastAt) summary.lastAt = rows[0].at;
    }
    await commit({ rows, states: { [key]: { mark, totals } }, limits: null });
    onProgress?.({ source: 'mistral-vibe', done, total: sessions.size, bytes: summary.bytes });
  }
  return summary;
}

module.exports = { importMistralVibe };
