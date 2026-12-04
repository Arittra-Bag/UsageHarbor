'use strict';
// Parts ported from CodeBurn (https://github.com/getagentseal/codeburn), MIT License, Copyright (c) 2026 AgentSeal.

const fs = require('node:fs');
const path = require('node:path');
const { exists, collect, extraRoots, importFiles, iso, count, newSummary } = require('./jsonl.cjs');

// Mux 0.32 renamed itself Xum: the root is XUM_ROOT, else ~/.xum, with MUX_ROOT and ~/.mux still read
// (src/common/constants/paths.ts). It writes <root>/sessions/<workspace>/chat.jsonl and each sub-agent's own
// <root>/sessions/<workspace>/subagent-transcripts/<task>/chat.jsonl, one message per line. session-usage.json beside
// them sums the same calls, so it is never read.
function wants(head) {
  const role = /"role":"([^"]+)"/.exec(head)?.[1];
  return !role || role === 'assistant';
}

// config.json maps project paths to workspace ids: { projects: [[projectPath, { workspaces: [{ id }] }]] }.
function projectNames(sessionsDir) {
  const names = new Map();
  try {
    const { projects } = JSON.parse(fs.readFileSync(path.join(path.dirname(sessionsDir), 'config.json'), 'utf8'));
    for (const [dir, entry] of Array.isArray(projects) ? projects : []) {
      if (typeof dir !== 'string') continue;
      // Trailing slashes trimmed in a loop, since /[\\/]+$/ backtracks on a long run of them.
      let end = dir.length;
      while (end > 0 && '\\/'.includes(dir[end - 1])) end--;
      const name = path.basename(dir.slice(0, end)) || null;
      for (const ws of Array.isArray(entry?.workspaces) ? entry.workspaces : []) {
        if (typeof ws?.id === 'string') names.set(ws.id, name);
      }
    }
  } catch {
    // No config means no project names, the calls still count.
  }
  return names;
}

// AI SDK v6+ reports inputTokens inclusive of cache reads and writes; AI SDK v5 Anthropic rows omitted them
// from inputTokens and carried no inputTokenDetails, so input < cached + cacheWrite identifies fresh-only rows.
function toRow(line, ctx, file, names) {
  const usage = line.metadata?.usage;
  if (line.role !== 'assistant' || !usage || typeof usage !== 'object') return null;
  const cached = count(usage.cachedInputTokens ?? usage.inputTokenDetails?.cacheReadTokens) ?? 0;
  const cacheWrite = count(line.metadata.providerMetadata?.anthropic?.cacheCreationInputTokens
    ?? usage.inputTokenDetails?.cacheWriteTokens) ?? 0;
  const cacheWrite1h = count(line.metadata.providerMetadata?.anthropic?.cacheCreation1hInputTokens) ?? 0;
  let input = count(usage.inputTokens);
  if (input !== null && !usage.inputTokenDetails && input < cached + cacheWrite) input += cached + cacheWrite;
  const output = count(usage.outputTokens);
  if (!input && !output) return null;
  const at = iso(line.metadata.timestamp ?? line.createdAt);
  if (!at) throw new Error('timestamp');
  const dir = path.dirname(file);
  const sub = path.basename(path.dirname(dir)) === 'subagent-transcripts';
  const session = path.basename(dir);
  const workspace = sub ? path.basename(path.dirname(path.dirname(dir))) : session;
  const raw = typeof line.metadata.model === 'string' ? line.metadata.model : '';
  const colon = raw.indexOf(':');
  ctx.n = (ctx.n ?? 0) + 1;
  return {
    source: 'mux',
    extId: `mux:${session}:${typeof line.id === 'string' && line.id ? line.id : '#' + ctx.n}`,
    at,
    provider: colon > 0 ? raw.slice(0, colon) : null,
    model: raw ? raw.slice(colon + 1) : null,
    client: 'Mux',
    project: names.get(workspace) ?? null,
    branch: null,
    session,
    endpoint: 'mux',
    status: 200,
    milliseconds: null,
    input,
    cached,
    cacheWrite,
    cacheWrite1h: Math.min(cacheWrite1h, cacheWrite),
    output,
    reasoning: count(usage.reasoningTokens ?? usage.outputTokenDetails?.reasoningTokens),
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: null,
    agent: sub ? 'subagent' : 'main',
  };
}

async function importMux({ home, env, state, commit, onProgress, only, extra }) {
  const sessions = (base) => path.join(base, 'sessions');
  const explicit = env?.XUM_ROOT || env?.MUX_ROOT;
  const homes = explicit ? [path.resolve(explicit)] : [path.join(home, '.xum'), path.join(home, '.mux')];
  const real = (dir) => {
    try {
      return fs.realpathSync(dir);
    } catch {
      return dir;
    }
  };
  // The move to ~/.xum can leave ~/.mux as a link to it, so a folder reached twice is read once.
  const roots = [
    ...homes.map((dir) => ({ dir: sessions(dir), account: null })),
    ...extraRoots(extra, 'mux', (base) => [sessions(base), sessions(path.join(base, '.xum')), sessions(path.join(base, '.mux'))]),
  ].filter((root) => exists(root.dir)).filter((root, index, all) => all.findIndex((other) => real(other.dir) === real(root.dir)) === index);
  const summary = newSummary('mux', 'Mux', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, ['chat.jsonl'], only);
  for (const file of accounts.keys()) if (path.basename(file) !== 'chat.jsonl') accounts.delete(file);
  const names = new Map(roots.map((root) => [root.dir, projectNames(root.dir)]));
  const namesOf = (file) => names.get(roots.find((root) => file.startsWith(root.dir + path.sep))?.dir) ?? new Map();
  const source = {
    id: 'mux',
    keyPrefix: 'mux',
    wants,
    newCtx: () => ({ n: 0 }),
    onLine(line, ctx, emit, file) {
      const row = toRow(line, ctx, file, namesOf(file));
      if (row) emit(row);
    },
  };
  await importFiles({ source, files: [...accounts.keys()], state, commit, summary, onProgress, accounts });
  return summary;
}

module.exports = { importMux };
