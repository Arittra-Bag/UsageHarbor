'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { exists, collect, extraRoots, importJsonFiles, iso, count, project, newSummary } = require('./jsonl.cjs');

// Zoo Code is the Roo Code fork that writes the same task format (splitrail zoo_code.rs reuses its Roo parser).
const EXTENSIONS = {
  'saoudrizwan.claude-dev': 'Cline', 'rooveterinaryinc.roo-cline': 'Roo Code', 'kilocode.kilo-code': 'Kilo Code',
  'zoocodeorganization.zoo-code': 'Zoo Code',
};
const EDITORS = ['Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf'];
// VS Code Remote and code-server keep the extension's storage under the remote home.
const SERVERS = ['.vscode-server', '.vscode-server-insiders'];
// Roo 3.29.5 (released 2025-11-01, which Kilo Code shares) started saving tokensIn with the cache buckets included.
// Before it only the OpenAI protocol did. Cline keeps the three disjoint (tokscale roocode.rs explains both).
const GROSS_FROM = Date.parse('2025-11-02T00:00:00Z');

function userDirs(home, env, platform) {
  const base = platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
    : platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
      : env.XDG_CONFIG_HOME || path.join(home, '.config');
  return [...EDITORS.map((editor) => path.join(base, editor, 'User')), ...SERVERS.map((server) => path.join(home, server, 'data', 'User'))];
}

// The Cline CLI resolves each level on its own: sessions, then data, then root, ignoring blank values.
function cliSessions(home, env) {
  const value = (name) => (typeof env[name] === 'string' && env[name].trim()) || null;
  return value('CLINE_SESSION_DATA_DIR')
    || path.join(value('CLINE_DATA_DIR') || path.join(value('CLINE_DIR') || path.join(home, '.cline'), 'data'), 'sessions');
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const taskDirs = (user) => Object.keys(EXTENSIONS).map((id) => path.join(user, 'globalStorage', id, 'tasks'));

function extensionOf(file) {
  // Own keys only, so a folder named like an Object property (constructor) is never taken for an extension.
  return file.split(/[\\/]/).find((part) => Object.hasOwn(EXTENSIONS, part.toLowerCase()))?.toLowerCase() ?? 'saoudrizwan.claude-dev';
}

// Older entries name no model, so the last <model> tag of the task's environment details stands in for them.
function historyModel(file) {
  try {
    const text = fs.readFileSync(path.join(path.dirname(file), 'api_conversation_history.json'), 'utf8');
    const tags = [...text.matchAll(/<model>([^<]{1,200})<\/model>/g)];
    return tags.length ? tags.at(-1)[1].trim() || null : null;
  } catch {
    return null;
  }
}

function toRow(entry, info) {
  if (entry?.type !== 'say' || entry.say !== 'api_req_started' || typeof entry.text !== 'string') return null;
  const request = JSON.parse(entry.text);
  const tokensIn = count(request.tokensIn);
  const tokensOut = count(request.tokensOut);
  // The entry is written when the request starts and filled in when it ends.
  if (tokensIn === null && tokensOut === null) return null;
  const at = iso(entry.ts);
  if (!at) throw new Error('ts');
  const reads = count(request.cacheReads) ?? 0;
  const writes = count(request.cacheWrites) ?? 0;
  const protocol = typeof request.apiProtocol === 'string' ? request.apiProtocol.trim() : '';
  const gross = info.extension !== 'saoudrizwan.claude-dev'
    && (Date.parse(at) >= GROSS_FROM || protocol.split('/').at(-1).toLowerCase() === 'openai');
  const model = entry.modelInfo?.modelId || info.model();
  // A routed protocol (bedrock/anthropic) names who served the call; a bare one only names the wire format.
  const provider = (protocol.includes('/') && protocol) || entry.modelInfo?.providerId
    || (typeof model === 'string' && model.includes('/') ? model.split('/')[0] : null) || protocol || null;
  return {
    source: 'cline',
    extId: `cline:${info.extension}:${info.task}:${entry.ts}`,
    at,
    provider,
    model: typeof model === 'string' ? model : null,
    client: EXTENSIONS[info.extension],
    project: null,
    branch: null,
    session: info.task,
    endpoint: 'cline',
    status: 200,
    milliseconds: null,
    via: 'vscode',
    input: tokensIn === null ? null : gross ? tokensIn : tokensIn + reads + writes,
    cached: reads,
    cacheWrite: writes,
    cacheWrite1h: 0,
    output: tokensOut,
    reasoning: null,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: Number.isFinite(request.cost) && request.cost > 0 ? request.cost : null,
    agent: null,
  };
}

// One Cline CLI assistant message, or the session's metadata.usage rollup when no message carries metrics.
function cliRow(metrics, model, info) {
  const tokensIn = count(metrics?.inputTokens);
  const tokensOut = count(metrics?.outputTokens);
  const reads = count(metrics?.cacheReadTokens) ?? 0;
  const writes = count(metrics?.cacheWriteTokens) ?? 0;
  const cost = metrics?.cost ?? metrics?.totalCost;
  // An all zero entry is a placeholder written before the call returns.
  const paid = cost > 0;
  if (!tokensIn && !tokensOut && !reads && !writes && !paid) return null;
  const at = iso(info.ts) || iso(info.meta.started_at);
  if (!at) throw new Error('ts');
  return {
    source: 'cline',
    extId: `cline-cli:${info.session}:${info.id}`,
    at,
    provider: (typeof info.provider === 'string' && info.provider) || null,
    model: (typeof model === 'string' && model) || null,
    client: 'Cline CLI',
    project: project(info.meta.workspace_root || info.meta.cwd),
    branch: null,
    session: info.session,
    endpoint: 'cline',
    status: 200,
    milliseconds: null,
    via: 'cli',
    // inputTokens already holds the cache reads and writes, which the CLI prices out of it.
    input: tokensIn === null ? null : Math.max(tokensIn, reads + writes),
    cached: reads,
    cacheWrite: writes,
    cacheWrite1h: 0,
    output: tokensOut,
    reasoning: null,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: Number.isFinite(cost) && cost > 0 ? cost : null,
    agent: null,
    ...(info.rollup ? { granularity: 'session' } : {}),
  };
}

// Returns the rollup's running totals for the file's state, or undefined when no rollup was read.
function onCliFile(data, file, emit, skip, before) {
  const dir = path.dirname(file);
  const meta = readJson(path.join(dir, `${path.basename(file).slice(0, -'.messages.json'.length)}.json`)) || {};
  const session = [meta.session_id, data?.sessionId].find((id) => typeof id === 'string' && id) || path.basename(dir);
  let metered = false;
  (Array.isArray(data?.messages) ? data.messages : []).forEach((message, index) => {
    if (message?.role !== 'assistant' || !message.metrics) return;
    metered = true;
    try {
      const row = cliRow(message.metrics, message.modelInfo?.id || meta.model, {
        meta, session, id: message.id || index, ts: message.ts, provider: message.modelInfo?.provider || meta.provider,
      });
      if (row) emit(row);
    } catch {
      skip();
    }
  });
  // usage, not aggregateUsage, which adds subagents that have their own session folders.
  if (metered || !meta.metadata?.usage) return;
  // The rollup is a running total, so each run emits only what grew since the totals the run before saved, as droid.cjs does.
  const usage = meta.metadata.usage;
  const cost = usage.cost ?? usage.totalCost;
  const totals = [...['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'].map((name) => count(usage[name]) ?? 0),
    Number.isFinite(cost) && cost > 0 ? cost : 0];
  const [inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, grown] = totals.map((total, index) => Math.max(0, total - (before?.[index] ?? 0)));
  try {
    // Growth from nothing keeps the old rollup id, so a session stored before totals were saved is not counted twice. Later
    // ids name the totals grown from, not the ones reached, so a lost state gives the rollup id again and the ledger drops it.
    const id = before?.some((total) => total > 0) ? before.join('-') : 'rollup';
    const row = cliRow({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, cost: grown }, meta.model,
      { meta, session, id, rollup: true, ts: meta.ended_at, provider: meta.provider });
    if (row) emit(row);
    return totals;
  } catch {
    skip();
  }
}

async function importCline({ home, env, platform, state, commit, onProgress, only, extra }) {
  const roots = [
    ...[...userDirs(home, env, platform).flatMap(taskDirs), cliSessions(home, env)].filter(exists).map((dir) => ({ dir, account: null })),
    // An extra folder may be an editor's User folder, its globalStorage, one extension's folder, or a Cline CLI folder.
    ...extraRoots(extra, 'cline', (base) => [...taskDirs(base), ...taskDirs(path.dirname(base)), path.join(base, 'tasks'),
      path.join(base, 'sessions'), path.join(base, 'data', 'sessions')]),
  ];
  const summary = newSummary('cline', 'Cline, Cline CLI, Roo Code, Kilo Code, Zoo Code', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  // A Cline CLI session keeps its rollup in <id>.json beside <id>.messages.json, so a change to either reads the session.
  const metaOf = (file) => `${file.slice(0, -'.messages.json'.length)}.json`;
  const wanted = only && [...only, ...only.map((file) => file.replace(/\.json$/, '.messages.json')).filter((file) => fs.existsSync(file))];
  const accounts = collect(roots, [`${path.sep}ui_messages.json`, '/ui_messages.json', '.messages.json'], wanted);
  // Rollup totals by state key, saved with the file's state when it is committed.
  const rollups = {};
  const save = (batch) => {
    for (const key of Object.keys(batch.states)) if (rollups[key]) batch.states[key].totals = rollups[key];
    return commit(batch);
  };
  const source = {
    id: 'cline',
    keyPrefix: 'cline',
    stamp(file) {
      if (!file.endsWith('.messages.json')) return null;
      try {
        const stat = fs.statSync(metaOf(file));
        return `${stat.size}:${stat.mtimeMs}`;
      } catch {
        return '';
      }
    },
    onFile(data, file, emit, skip) {
      if (file.endsWith('.messages.json')) {
        rollups[`cline:${file}`] = onCliFile(data, file, emit, skip, state[`cline:${file}`]?.totals);
        return;
      }
      let model;
      const info = {
        extension: extensionOf(file),
        task: path.basename(path.dirname(file)),
        model: () => (model === undefined ? (model = historyModel(file)) : model),
      };
      for (const entry of Array.isArray(data) ? data : []) {
        try {
          const row = toRow(entry, info);
          if (row) emit(row);
        } catch {
          skip();
        }
      }
    },
  };
  await importJsonFiles({ source, files: [...accounts.keys()], state, commit: save, summary, onProgress, accounts });
  return summary;
}

module.exports = { importCline };
