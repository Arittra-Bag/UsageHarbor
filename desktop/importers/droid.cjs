'use strict';

// Parts ported from CodeBurn (https://github.com/getagentseal/codeburn), MIT License, Copyright (c) 2026 AgentSeal.
const fs = require('node:fs');
const path = require('node:path');
const { exists, collect, extraRoots, iso, count, project, newSummary } = require('./jsonl.cjs');

const SUFFIX = '.settings.json';
// Factory Router labels name no real model. The last routed one stands in.
const ROUTERS = new Set(['auto', 'agent_review']);

// "custom:GLM-5.1-[Proxy]-0" is a bring-your-own model with a provider tag and an index, so both come off.
// Plain string code, since bracket and dash regexes backtrack for seconds on a hostile settings file.
function customModel(name) {
  let out = '';
  let from = 0;
  for (let open = name.indexOf('['); open >= 0; open = name.indexOf('[', from)) {
    const close = name.indexOf(']', open);
    if (close < 0) break;
    out += name.slice(from, open);
    from = close + 1;
  }
  out = (out + name.slice(from)).replace(/-\d+$/, '');
  let end = out.length;
  while (out[end - 1] === '-') end--;
  return out.slice(0, end);
}

function modelOf(settings) {
  const raw = ROUTERS.has(String(settings.model).toLowerCase()) ? settings.effectiveFactoryRouterModel?.modelId ?? settings.model : settings.model;
  if (typeof raw !== 'string' || !raw) return null;
  return raw.startsWith('custom:') ? customModel(raw.slice(7)) : raw;
}

// The transcript next to the settings starts with a session_start line that names the working folder.
function cwdOf(file) {
  let fd;
  try {
    fd = fs.openSync(`${file.slice(0, -SUFFIX.length)}.jsonl`, 'r');
    const head = Buffer.alloc(64 * 1024);
    const text = head.toString('utf8', 0, fs.readSync(fd, head, 0, head.length, 0));
    const line = JSON.parse(text.slice(0, text.indexOf('\n') + 1 || undefined));
    return line?.type === 'session_start' && typeof line.cwd === 'string' ? line.cwd : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// Droid rewrites <session>.settings.json in place with running totals. Input, cache reads, cache writes and output are
// disjoint and thinking comes on top of output (tokscale droid.rs and ccusage droid both read them this way).
const FIELDS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'thinkingTokens'];

// totals are the session's counters now, before the ones the last run saw. Returns the row for what was added, or null.
function toRow(settings, file, stat, totals, before) {
  const from = totals.map((total, index) => count(before?.[index]) ?? 0);
  const [fresh, out, read, write, thinking] = totals.map((total, index) => Math.max(0, total - from[index]));
  if (!fresh && !out && !read && !write && !thinking) return null;
  // The file time is when the totals were last written. Usage cannot predate the provider lock.
  const at = iso(Math.max(stat.mtimeMs, Date.parse(settings.providerLockTimestamp) || 0));
  if (!at) throw new Error('time');
  const session = path.basename(file, SUFFIX);
  return {
    source: 'droid',
    // Names the totals this step grew from, not the ones reached, so a lost state gives the first id again and the ledger drops it.
    extId: `droid:${session}:${from.join('.')}`,
    at,
    provider: typeof settings.providerLock === 'string' && settings.providerLock ? settings.providerLock : null,
    model: modelOf(settings),
    client: 'Droid',
    project: project(cwdOf(file)),
    branch: null,
    session,
    endpoint: 'droid',
    status: 200,
    milliseconds: null,
    input: fresh + read + write,
    cached: read,
    cacheWrite: write,
    cacheWrite1h: 0,
    output: out + thinking,
    reasoning: thinking,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: null,
    agent: null,
    via: 'cli',
    seat: null,
    granularity: 'session',
  };
}

// State is one entry per file: { size, mtimeMs, totals }. The ledger keeps the first row of an id, so each run emits
// only what a session added since the run before.
async function importDroid({ home, env, state, commit, onProgress, only, extra }) {
  const sessions = (base) => path.join(base, 'sessions');
  const roots = [
    { dir: sessions(env.FACTORY_DIR || path.join(home, '.factory')), account: null },
    ...extraRoots(extra, 'droid', (base) => [sessions(base), sessions(path.join(base, '.factory'))]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('droid', 'Droid', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, [SUFFIX], only);
  let done = 0;
  for (const [file, account] of accounts) {
    done++;
    const key = `droid:${file}`;
    summary.keys.push(key);
    summary.files++;
    const previous = state[key];
    let row;
    let saved;
    try {
      const stat = fs.statSync(file);
      if (previous && previous.size === stat.size && previous.mtimeMs === stat.mtimeMs) continue;
      const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
      summary.bytes += stat.size;
      const usage = settings?.tokenUsage && typeof settings.tokenUsage === 'object' ? settings.tokenUsage : {};
      const totals = FIELDS.map((name) => count(usage[name]) ?? 0);
      row = toRow(settings, file, stat, totals, Array.isArray(previous?.totals) ? previous.totals : null);
      saved = { size: stat.size, mtimeMs: stat.mtimeMs, totals };
    } catch {
      // A file mid write keeps its old state and is tried again next run.
      summary.skipped++;
      continue;
    }
    if (row) {
      row.account = account;
      summary.rows++;
      if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
    }
    await commit({ rows: row ? [row] : [], states: { [key]: saved }, limits: null });
    onProgress?.({ source: 'droid', done, total: accounts.size, bytes: summary.bytes });
  }
  return summary;
}

module.exports = { importDroid };
