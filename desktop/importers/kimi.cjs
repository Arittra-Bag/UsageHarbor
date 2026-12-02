'use strict';

// Parts ported from CodeBurn (https://github.com/getagentseal/codeburn), MIT License, Copyright (c) 2026 AgentSeal.
// Parts ported from ccusage (https://github.com/ryoppippi/ccusage), MIT License, Copyright (c) 2025 ryoppippi.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { exists, inside, collect, extraRoots, importFiles, iso, count, project, newSummary } = require('./jsonl.cjs');

// Kimi Code writes <home>/sessions/<workspace>/<session>/agents/<agent>/wire.jsonl. The older Kimi CLI writes
// <share>/sessions/<workdir md5>/<session>/wire.jsonl and .../<session>/subagents/<agent>/wire.jsonl.
const TYPES = new Set(['usage.record', 'llm.request', 'StatusUpdate']);

// The CLI is Python and may write "type": "x" with a space. A CLI line's first type is its message type.
function wants(head) {
  const type = /"type"\s*:\s*"([^"]+)"/.exec(head)?.[1];
  return !type || TYPES.has(type);
}

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// kimi.json lists the CLI's work folders. Session folders are named by the md5 of the path, prefixed by kaos when remote.
function cliProjects(share) {
  const names = new Map();
  const dirs = readJson(path.join(share, 'kimi.json'))?.work_dirs;
  for (const entry of Array.isArray(dirs) ? dirs : []) {
    const dir = text(entry?.path);
    if (!dir) continue;
    // md5 only matches Kimi's own folder names here, it protects nothing.
    const hash = crypto.createHash('md5').update(dir, 'utf8').digest('hex'); // NOSONAR
    names.set(hash, project(dir));
    if (text(entry.kaos) && entry.kaos !== 'local') names.set(`${entry.kaos}_${hash}`, project(dir));
  }
  return names;
}

// Session, agent and project for one wire file, worked out from its folders once per run.
function describe(file, cache) {
  const agentDir = path.dirname(file);
  const parent = path.basename(path.dirname(agentDir));
  if (parent === 'agents') {
    const sessionDir = path.dirname(path.dirname(agentDir));
    const state = readJson(path.join(sessionDir, 'state.json'));
    const workspace = path.basename(path.dirname(sessionDir));
    return {
      code: true,
      client: 'Kimi Code',
      session: path.basename(sessionDir).replace(/^session_/, ''),
      agentId: path.basename(agentDir),
      agent: path.basename(agentDir) === 'main' ? 'main' : 'subagent',
      project: project(text(state?.workDir) ?? text(state?.cwd)) ?? /^wd_(.+)_[a-f0-9]{12}$/i.exec(workspace)?.[1] ?? null,
    };
  }
  const sub = parent === 'subagents';
  const sessionDir = sub ? path.dirname(path.dirname(agentDir)) : agentDir;
  const hashDir = path.dirname(sessionDir);
  const share = path.dirname(path.dirname(hashDir));
  if (!cache.has(share)) cache.set(share, cliProjects(share));
  return {
    code: false,
    client: 'Kimi CLI',
    session: path.basename(sessionDir),
    agentId: sub ? path.basename(agentDir) : 'main',
    agent: sub ? 'subagent' : 'main',
    project: cache.get(share).get(path.basename(hashDir)) ?? null,
  };
}

function toRow(line, ctx, info, cliModel) {
  let usage;
  let at;
  let model;
  let side = false;
  if (info.code) {
    // usage.record carries only the configured alias. The llm.request before it names the real model.
    if (line.type === 'llm.request') {
      const real = text(line.model);
      if (real) {
        ctx.model = real;
        if (text(line.modelAlias)) ctx.aliases[text(line.modelAlias)] = real;
      }
      return null;
    }
    // Every record is one call. usageScope names where it ran: turn, or outside one for session (compaction and
    // other operations) and prediction (agent-core-v2 usageAgentModel.ts). Kimi Code sums them all.
    if (line.type !== 'usage.record') return null;
    side = line.usageScope !== undefined && line.usageScope !== 'turn';
    const raw = line.usage;
    if (!raw || typeof raw !== 'object') return null;
    usage = { input: raw.inputOther, cached: raw.inputCacheRead, cacheWrite: raw.inputCacheCreation, output: raw.output };
    at = iso(line.time);
    const alias = text(line.model);
    model = (alias && ctx.aliases[alias]) || ctx.model || alias?.replace(/^kimi-code\//, '') || null;
  } else {
    const payload = line.message?.payload;
    const raw = payload?.token_usage;
    if (line.message?.type !== 'StatusUpdate' || !raw || typeof raw !== 'object') return null;
    usage = { input: raw.input_other, cached: raw.input_cache_read, cacheWrite: raw.input_cache_creation, output: raw.output };
    at = typeof line.timestamp === 'number' ? iso(line.timestamp * 1000) : null;
    model = text(payload.model) ?? cliModel;
  }
  const tokens = { input: count(usage.input) ?? 0, cached: count(usage.cached) ?? 0, cacheWrite: count(usage.cacheWrite) ?? 0, output: count(usage.output) ?? 0 };
  // Status updates without spend are context readings, not calls.
  if (!tokens.input && !tokens.cached && !tokens.cacheWrite && !tokens.output) return null;
  if (!at) throw new Error('time');
  // Calls outside a turn keep their own counter, so the ids of turn calls stay what earlier versions gave them.
  const ordinal = side ? `s${(ctx.s = (ctx.s ?? 0) + 1)}` : ++ctx.n;
  return {
    source: 'kimi',
    extId: `kimi:${info.code ? 'code' : 'cli'}:${info.session}:${info.agentId}:${ordinal}`,
    at,
    provider: 'moonshot',
    model,
    client: info.client,
    project: info.project,
    branch: null,
    session: info.session,
    endpoint: 'kimi',
    status: 200,
    milliseconds: null,
    // inputOther leaves out the cache, and the ledger's input is the whole prompt.
    input: tokens.input + tokens.cached + tokens.cacheWrite,
    cached: tokens.cached,
    cacheWrite: tokens.cacheWrite,
    cacheWrite1h: 0,
    output: tokens.output,
    reasoning: null,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: null,
    agent: info.agent,
    via: info.via,
    seat: null,
  };
}

async function importKimi({ home, env, platform, state, commit, onProgress, only, extra }) {
  const sessions = (base) => path.join(base, 'sessions');
  // The Kimi desktop app runs an embedded Kimi Code with its own home.
  const desktop = sessions(path.join(home, 'Library', 'Application Support', 'kimi-desktop', 'daimon-share', 'daimon', 'runtime', 'kimi-code', 'home'));
  const codeHome = text(env?.KIMI_CODE_HOME);
  const roots = [
    ...(codeHome ? [sessions(path.resolve(codeHome))] : [sessions(path.join(home, '.kimi-code')), ...(platform === 'darwin' ? [desktop] : [])]),
    sessions(text(env?.KIMI_SHARE_DIR) ? path.resolve(env.KIMI_SHARE_DIR) : path.join(home, '.kimi')),
  ].map((dir) => ({ dir, account: null }));
  const all = [
    ...roots,
    ...extraRoots(extra, 'kimi', (base) => [sessions(base), sessions(path.join(base, '.kimi-code')), sessions(path.join(base, '.kimi'))]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('kimi', 'Kimi Code, Kimi CLI', all.map((root) => root.dir));
  summary.found = all.length > 0;
  const accounts = collect(all, ['wire.jsonl'], only);
  for (const file of accounts.keys()) if (path.basename(file) !== 'wire.jsonl') accounts.delete(file);
  // shortcut: the CLI keeps no model per call, so every CLI row gets KIMI_MODEL_NAME or the plan's default name.
  const cliModel = text(env?.KIMI_MODEL_NAME) ?? 'kimi-for-coding';
  const projects = new Map();
  const infos = new Map();
  const source = {
    id: 'kimi',
    // :2 so that 2.0.1's positions are not found and each wire is read once more from the top, for the calls outside a
    // turn it skipped. Turn calls get the ids they had, so the ledger adds only what is new.
    keyPrefix: 'kimi:2',
    wants,
    newCtx: () => ({ n: 0, model: null, aliases: {} }),
    onLine(line, ctx, emit, file) {
      if (!infos.has(file)) infos.set(file, { ...describe(file, projects), via: inside(desktop, file) ? 'desktop' : null });
      const row = toRow(line, ctx, infos.get(file), cliModel);
      if (row) emit(row);
    },
  };
  await importFiles({ source, files: [...accounts.keys()], state, commit, summary, onProgress, accounts });
  return summary;
}

module.exports = { importKimi };
