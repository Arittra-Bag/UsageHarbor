'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { exists, collect, extraRoots, importFiles, iso, count, project, newSummary, limitTracker, NO_LIMITS, identityOf, BATCH } = require('./jsonl.cjs');

// Copilot CLI keeps ~/.copilot/session-state/<session>/events.jsonl. Each billed call is a session.usage_record,
// helper calls (titles and the like) are model.model_call_success events, and the latter carry the quota snapshots.
// Sessions run by VS Code's agent host write neither, only the session.shutdown rollup.
const WANTED = /"type":"(session\.start|session\.model_change|session\.usage_record|model\.model_call_success|session\.shutdown)"/;
// totalNanoAiu is the call's charge in AI units; tokscale converts at 1e11 per USD. `cost` is a request multiplier.
const NANO_AIU_PER_USD = 1e11;

const usd = (nano) => (Number.isFinite(nano) && nano > 0 ? nano / NANO_AIU_PER_USD : null);
const agentOf = (...labels) => (labels.some((label) => typeof label === 'string' && /sub-?agent/i.test(label)) ? 'subagent' : 'main');
const text = (value) => (typeof value === 'string' && value ? value : null);
const VIA = { 'github/cli': 'cli', 'vscode-agent-host': 'vscode' };

function newCtx() {
  return { session: null, cwd: null, model: null, calls: false };
}

// workspace.yaml beside events.jsonl names the front end in a top-level `client_name:` line.
function viaOf(file) {
  try {
    const raw = fs.readFileSync(path.join(path.dirname(file), 'workspace.yaml'), 'utf8').match(/^client_name:(.*)$/m)?.[1].replace(/^[ \t]+/, '') ?? '';
    // A comment starts at the first # after whitespace. Found with search, since /\s+#.*$/ backtracks on long blank runs.
    const comment = raw.search(/\s#/);
    const name = (comment < 0 ? raw : raw.slice(0, comment)).trim().replace(/^(['"])(.*)\1$/, '$2');
    return name ? VIA[name] ?? name : null;
  } catch {
    return null;
  }
}

function row(ctx, fields) {
  return {
    source: 'copilot', provider: 'copilot', client: 'Copilot CLI', project: project(ctx.cwd), branch: null, session: ctx.session,
    endpoint: 'copilot', status: 200, cacheWrite1h: 0, speed: null, geo: null, keyHint: null, ...(ctx.via && { via: ctx.via }), ...fields,
  };
}

// Input counts are the whole prompt: inputTokens equals fresh plus cacheReadTokens plus cacheWriteTokens on real records.
function fromUsageRecord(line, ctx) {
  const usage = line.data?.usage;
  if (!usage) return null;
  const at = iso(line.timestamp);
  if (!at) throw new Error('timestamp');
  const id = text(usage.serviceRequestId) ?? text(usage.providerCallId) ?? text(usage.apiCallId) ?? `${ctx.session}:${line.id}`;
  return row(ctx, {
    extId: `copilot:${id}`, at, provider: text(usage.provider?.id) ?? 'copilot', model: text(usage.model) ?? ctx.model,
    milliseconds: count(usage.duration), input: count(usage.inputTokens), cached: count(usage.cacheReadTokens) ?? 0,
    cacheWrite: count(usage.cacheWriteTokens) ?? 0, output: count(usage.outputTokens), reasoning: count(usage.reasoningTokens),
    knownCost: usd(usage.copilotUsage?.totalNanoAiu), agent: agentOf(usage.initiator, usage.interactionType),
  });
}

// OpenAI-style usage: prompt_tokens includes cached tokens and completion_tokens includes reasoning.
function fromModelCall(line, ctx, limits) {
  const data = line.data || {};
  const at = iso(line.timestamp);
  if (!at) throw new Error('timestamp');
  const quota = data.quotaSnapshots?.premium_interactions;
  if (quota && typeof quota === 'object') limits.offer(limitOf(quota, at));
  const usage = data.responseChunk?.usage ?? data.responseUsage;
  if (!usage) return null;
  const details = usage.prompt_tokens_details || {};
  const id = text(data.serviceRequestId) ?? text(data.requestId) ?? `${ctx.session}:${line.id}`;
  return row(ctx, {
    extId: `copilot:${id}`, at, provider: text(data.provider?.id) ?? 'copilot',
    model: text(data.modelCall?.model) ?? text(data.responseChunk?.model) ?? ctx.model, milliseconds: count(data.modelCallDurationMs),
    input: count(usage.prompt_tokens), cached: count(details.cached_tokens) ?? 0,
    cacheWrite: count(details.cache_creation_tokens) ?? count(details.cache_write_tokens) ?? 0, output: count(usage.completion_tokens),
    reasoning: count(usage.completion_tokens_details?.reasoning_tokens), knownCost: usd(data.copilotUsage?.total_nano_aiu),
    agent: agentOf(data.modelCall?.initiator),
  });
}

// One row per shutdown, which is one per session unless it was resumed. Each resumed leg appends a rollup whose
// counters include the legs before it, so a leg counts only what grew. A total that shrank means the counters reset.
function fromShutdown(line, ctx) {
  const metrics = Object.entries(line.data?.modelMetrics || {}).filter(([, entry]) => entry?.usage);
  if (!metrics.length) return null;
  const at = iso(line.timestamp) ?? iso(line.data.sessionStartTime);
  if (!at) throw new Error('timestamp');
  const total = { input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0, nano: 0 };
  for (const [, { usage, totalNanoAiu }] of metrics) {
    total.input += count(usage.inputTokens) ?? 0;
    total.cached += count(usage.cacheReadTokens) ?? 0;
    total.cacheWrite += count(usage.cacheWriteTokens) ?? 0;
    total.output += count(usage.outputTokens) ?? 0;
    total.reasoning += count(usage.reasoningTokens) ?? 0;
    total.nano += Number.isFinite(totalNanoAiu) && totalNanoAiu > 0 ? totalNanoAiu : 0;
  }
  const before = ctx.rollup && total.input >= ctx.rollup.input ? ctx.rollup : null;
  const grew = (key) => Math.max(0, total[key] - (before?.[key] ?? 0));
  // The bill keeps running through a counter reset, so it is compared on its own.
  const nano = ctx.rollup && total.nano >= ctx.rollup.nano ? total.nano - ctx.rollup.nano : total.nano;
  ctx.rollup = total;
  ctx.legs = (ctx.legs ?? 0) + 1;
  if (!grew('input') && !grew('output') && !nano) return null;
  return row(ctx, {
    extId: `copilot:${ctx.session}:shutdown:${ctx.legs}`, at, model: metrics.length === 1 ? metrics[0][0] : text(line.data.currentModel) ?? ctx.model,
    milliseconds: null, input: grew('input'), cached: grew('cached'), cacheWrite: grew('cacheWrite'), output: grew('output'),
    reasoning: grew('reasoning'), knownCost: usd(nano), agent: 'main', granularity: 'session',
  });
}

function limitOf(quota, at) {
  const remaining = Number.isFinite(quota.remainingPercentage) ? quota.remainingPercentage : null;
  const used = count(quota.usedRequests);
  const entitlement = count(quota.entitlementRequests);
  const usedPercent = remaining !== null ? 100 - remaining : used !== null && entitlement ? (used / entitlement) * 100 : null;
  return {
    at,
    plan: null,
    windows: [{
      name: 'premium requests', usedPercent: usedPercent === null ? null : Math.round(usedPercent * 100) / 100, used, entitlement,
      resetsAt: quota.resetDate ? iso(quota.resetDate) : null, unlimited: quota.isUnlimitedEntitlement === true,
    }],
  };
}

function onLine(line, ctx, emit, limits, file) {
  const data = line.data || {};
  if (line.type === 'session.start') {
    ctx.session = text(data.sessionId) ?? ctx.session;
    ctx.cwd = text(data.context?.cwd) ?? ctx.cwd;
    ctx.model = text(data.selectedModel) ?? ctx.model;
    return;
  }
  ctx.session ??= path.basename(path.dirname(file));
  if (ctx.via === undefined) ctx.via = viaOf(file);
  if (line.type === 'session.model_change') {
    if (text(data.newModel) && data.newModel !== 'auto') ctx.model = data.newModel;
    return;
  }
  // A rollup repeats calls already counted, so it is read only for sessions that wrote none. A ctx saved before the
  // calls key existed may have counted calls already, so only an explicit false reads the rollup.
  if (line.type === 'session.shutdown') {
    const result = ctx.calls !== false ? null : fromShutdown(line, ctx);
    if (result) emit(result);
    return;
  }
  const result = line.type === 'session.usage_record' ? fromUsageRecord(line, ctx)
    : line.type === 'model.model_call_success' ? fromModelCall(line, ctx, limits) : null;
  if (result) {
    ctx.calls = true;
    emit(result);
  }
}

// Newer builds also copy each usage record into session-store.db. A session whose events file is here is counted from
// that file (the two have no shared id), so the database adds only sessions without one.
async function importStore({ file, account, stateDir }, { state, commit, summary }) {
  summary.files++;
  let db;
  let commitError = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((entry) => entry.name));
    if (!tables.has('assistant_usage_events')) return;
    const key = `copilot:${file}:assistant_usage_events`;
    summary.keys.push(key);
    const identity = identityOf(file, fs.statSync(file));
    const top = db.prepare('SELECT max(id) AS top FROM assistant_usage_events').get().top ?? 0;
    // A replaced or emptied database numbers its rows again, so its old cursor would skip them. Reading it again from
    // the start is safe, because each row's id keeps a call already stored from counting twice.
    const saved = state[key];
    let mark = saved?.identity === identity && Number.isSafeInteger(saved.id) && saved.id <= top ? saved.id : 0;
    const save = (rows) => Promise.resolve(commit({ rows, states: { [key]: { id: mark, identity } }, limits: null })).catch((error) => {
      commitError = error;
      throw error;
    });
    // An emptied table gives no page that would save the reset, and rows past the old cursor could arrive before the next read.
    if (saved && (saved.id !== mark || saved.identity !== identity)) await save([]);
    const join = tables.has('sessions');
    const page = db.prepare(`SELECT e.*, ${join ? 's.cwd' : 'NULL'} AS session_cwd FROM assistant_usage_events e
      ${join ? 'LEFT JOIN sessions s ON s.id = e.session_id' : ''} WHERE e.id > ? ORDER BY e.id LIMIT ?`);
    const hasFile = new Map();
    for (let slice; (slice = page.all(mark, BATCH)).length;) {
      const rows = [];
      for (const record of slice) {
        try {
          const session = String(record.session_id);
          if (!hasFile.has(session)) hasFile.set(session, fs.existsSync(path.join(stateDir, session, 'events.jsonl')));
          if (hasFile.get(session)) continue;
          const at = iso(record.created_at);
          if (!at) throw new Error('created_at');
          const entry = row({ session, cwd: record.session_cwd }, {
            extId: `copilot:store:${session}:${record.id}`, at, model: text(record.copilot_usage_model) ?? text(record.model),
            milliseconds: count(record.duration_ms), input: count(record.input_tokens), cached: count(record.cache_read_tokens) ?? 0,
            cacheWrite: count(record.cache_write_tokens) ?? 0, output: count(record.output_tokens), reasoning: count(record.reasoning_tokens),
            knownCost: usd(record.total_nano_aiu), agent: record.agent_id ? 'subagent' : agentOf(record.initiator),
          });
          entry.account = account;
          rows.push(entry);
          if (!summary.lastAt || at > summary.lastAt) summary.lastAt = at;
        } catch {
          summary.skipped++;
        }
      }
      mark = slice.at(-1).id;
      summary.rows += rows.length;
      await save(rows);
    }
  } catch (error) {
    if (commitError) throw commitError;
    summary.error = 'Could not read the Copilot CLI session store.';
  } finally {
    db?.close();
  }
}

async function importCopilot({ home, env, state, commit, onProgress, only, extra }) {
  const homes = [
    // COPILOT_HOME moves ~/.copilot: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference
    { dir: env?.COPILOT_HOME ? path.resolve(env.COPILOT_HOME) : path.join(home, '.copilot'), account: null },
    ...extraRoots(extra, 'copilot', (base) => [path.join(base, '.copilot')]),
  ];
  const roots = homes.map((entry) => ({ dir: path.join(entry.dir, 'session-state'), account: entry.account })).filter((root) => exists(root.dir));
  const stores = homes.map((entry) => ({ file: path.join(entry.dir, 'session-store.db'), account: entry.account, stateDir: path.join(entry.dir, 'session-state') }))
    .filter((store) => fs.existsSync(store.file) && (!only || only.includes(store.file) || only.includes(`${store.file}-wal`)));
  const storeFiles = homes.map((entry) => path.join(entry.dir, 'session-store.db')).filter((file) => fs.existsSync(file));
  const summary = newSummary('copilot', 'Copilot CLI', [...roots.map((root) => root.dir), ...storeFiles]);
  summary.found = roots.length > 0 || stores.length > 0;
  const accounts = collect(roots, [`${path.sep}events.jsonl`, '/events.jsonl'], only);
  const limits = limitTracker('copilot');
  const source = {
    id: 'copilot', keyPrefix: 'copilot', wants: (head) => WANTED.test(head), newCtx,
    onLine: (line, ctx, emit, file) => onLine(line, ctx, emit, accounts.get(file) === null ? limits : NO_LIMITS, file),
  };
  await importFiles({ source, files: [...accounts.keys()], state, commit, summary, onProgress, limits, accounts });
  for (const store of stores) await importStore(store, { state, commit, summary });
  const last = limits.take();
  if (last) await commit({ rows: [], states: {}, limits: last });
  return summary;
}

module.exports = { importCopilot };
