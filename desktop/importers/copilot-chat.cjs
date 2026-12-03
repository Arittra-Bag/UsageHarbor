'use strict';
// Parts ported from CodeBurn (https://github.com/getagentseal/codeburn), MIT License, Copyright (c) 2026 AgentSeal.

const fs = require('node:fs');
const path = require('node:path');
const { exists, collect, extraRoots, scanLines, iso, count, project, newSummary, identityOf, BATCH } = require('./jsonl.cjs');

// VS Code keeps one file per chat session in <User>/workspaceStorage/<hash>/chatSessions, and in
// <User>/globalStorage/emptyWindowChatSessions for a window with no folder. A .jsonl file is a journal: line kind 0 sets
// the whole session, 1 sets a path, 2 pushes onto an array (cut to `i` first), 3 deletes. VS Code rewrites the journal
// whole now and then, so it is always replayed from the start. Before VS Code 1.109 a session was one flat .json.
const SESSION_DIRS = new Set(['chatSessions', 'emptyWindowChatSessions']);
const FIELDS = 'requestId|timestamp|modelId|modelState|result|promptTokens|completionTokens|copilotCredits|modelTotals|elapsedMs';
// Most journal lines stream response text into one request. They are dropped unparsed, which keeps a long session cheap.
const SKIP = new RegExp(String.raw`^\{"kind":[123],"k":\["requests",\d+,"(?!(?:${FIELDS})")`);

const text = (value) => (typeof value === 'string' && value ? value : null);

function userDirs(home, env, platform) {
  let base = env.XDG_CONFIG_HOME || path.join(home, '.config');
  if (platform === 'darwin') base = path.join(home, 'Library', 'Application Support');
  else if (platform === 'win32') base = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  return [path.join(base, 'Code'), path.join(base, 'Code - Insiders'), path.join(home, '.vscode-server', 'data'), path.join(home, '.vscode-server-insiders', 'data')]
    .map((dir) => path.join(dir, 'User'));
}

// Workspace folders come first: when an empty window opens a folder VS Code copies its sessions there, and only the copy grows.
function sessionDirs(user) {
  let hashes = [];
  try {
    hashes = fs.readdirSync(path.join(user, 'workspaceStorage')).sort();
  } catch { /* No workspace has been opened here. */ }
  return [...hashes.map((hash) => path.join(user, 'workspaceStorage', hash, 'chatSessions')), path.join(user, 'globalStorage', 'emptyWindowChatSessions')].filter(exists);
}

// workspace.json beside chatSessions names the folder, or the .code-workspace file, as a URI.
function workspaceProject(file) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(path.dirname(file), '..', 'workspace.json'), 'utf8'));
    const name = project(decodeURIComponent(text(data.folder) ?? text(data.workspace) ?? ''))?.replace(/\.code-workspace$/, '');
    return name && name !== 'workspace.json' ? name : null;
  } catch {
    return null;
  }
}

// Replays one journal line onto the session. A path is walked through own keys only, so no line can reach a prototype.
function apply(root, { kind, k, v, i }) {
  if (kind === 0) return v;
  if (!Array.isArray(k) || !k.length || k.at(-1) === '__proto__') return root;
  let at = root;
  for (const key of k.slice(0, -1)) {
    if (!at || typeof at !== 'object' || !Object.hasOwn(at, key)) return root;
    at = at[key];
  }
  if (!at || typeof at !== 'object') return root;
  const last = k.at(-1);
  if (kind === 1) at[last] = v;
  else if (kind === 3) delete at[last];
  else if (kind === 2) {
    if (!Array.isArray(at[last])) at[last] = [];
    const list = at[last];
    if (Number.isSafeInteger(i) && i >= 0 && i < list.length) list.length = i;
    for (const item of Array.isArray(v) ? v : []) list.push(item);
  }
  return root;
}

// shortcut: a journal with a line over 64 MB is dropped and scanned again on each full run, stream the replay if one turns up.
async function readSession(file) {
  if (file.endsWith('.json')) return JSON.parse(fs.readFileSync(file, 'utf8'));
  let root;
  const result = await scanLines(fs.createReadStream(file, { highWaterMark: 1024 * 1024 }), 0, (head) => !SKIP.test(head), (line) => {
    try {
      root = apply(root, JSON.parse(line));
    } catch { /* One bad line does not lose the session. */ }
  });
  if (result.tooLong) throw new Error('line too long');
  return root;
}

function toRow(req, index, session, created, projectName) {
  // Pending (0) and waiting for input (4) requests still change. VS Code seals a request once it is complete, cancelled or failed.
  if (!req || typeof req !== 'object' || [0, 4].includes(req.modelState?.value)) return null;
  const meta = req.result?.metadata ?? {};
  const totals = Array.isArray(req.modelTotals) ? req.modelTotals.filter((entry) => entry && typeof entry === 'object') : [];
  const sum = (field) => totals.reduce((all, entry) => all + (count(entry[field]) ?? 0), 0);
  // modelTotals (Copilot Chat 0.69 on) covers every model call of the request. The Copilot engine counts cached tokens
  // inside inputTokens and the Claude SDK leaves them out, which only an input below the cached count shows. It is checked
  // per model, so a Claude SDK model beside a larger Copilot engine one still gets its cache back.
  // shortcut: a Claude SDK model whose fresh input tops its cached count is under counted, split by engine once the file names it.
  // Older requests give completionTokens for every call but the prompt of the last call only, with no cache split.
  const cached = sum('cachedTokens');
  const prompt = (entry) => {
    const fresh = count(entry.inputTokens) ?? 0;
    const hit = count(entry.cachedTokens) ?? 0;
    return fresh < hit ? fresh + hit : fresh;
  };
  const input = totals.length ? totals.reduce((all, entry) => all + prompt(entry), 0) : count(meta.promptTokens) || count(req.promptTokens);
  const output = totals.length ? sum('outputTokens') : count(req.completionTokens) || count(meta.outputTokens);
  // copilotCredits is GitHub's bill for the whole request, subagents included. One credit is $0.01.
  const credits = Number.isFinite(req.copilotCredits) && req.copilotCredits > 0 ? req.copilotCredits : null;
  if (!input && !output && !cached && credits === null) return null;
  const at = iso(req.timestamp) ?? iso(created);
  if (!at) throw new Error('timestamp');
  const modelId = text(req.modelId) ?? '';
  const slash = modelId.indexOf('/');
  const thinking = (Array.isArray(meta.toolCallRounds) ? meta.toolCallRounds : []).reduce((all, round) => all + (count(round?.thinking?.tokens) ?? 0), 0);
  return {
    source: 'copilot-chat',
    extId: `copilot-chat:${session}:${text(req.requestId) ?? '#' + index}`,
    at,
    provider: slash > 0 ? modelId.slice(0, slash) : 'copilot',
    model: text(meta.resolvedModel) ?? (totals.length === 1 ? text(totals[0].model) : null) ?? (modelId.slice(slash + 1) || null),
    client: 'Copilot Chat',
    project: projectName,
    branch: null,
    session,
    endpoint: 'copilot-chat',
    status: 200,
    milliseconds: count(req.elapsedMs),
    input: input ?? null,
    cached,
    cacheWrite: 0,
    cacheWrite1h: 0,
    output: output ?? null,
    reasoning: thinking || null,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: credits === null ? null : credits / 100,
    agent: null,
    via: 'vscode',
    seat: null,
  };
}

async function importCopilotChat({ home, env, platform, state, commit, onProgress, only, extra }) {
  const roots = [
    ...userDirs(home, env, platform).flatMap(sessionDirs).map((dir) => ({ dir, account: null })),
    // An extra folder may be an editor's data folder, its User folder, its workspaceStorage or one chatSessions folder.
    ...extraRoots(extra, 'copilot-chat', (base) => [path.join(base, 'User')]).flatMap(({ dir, account }) => {
      const dirs = sessionDirs(dir);
      return (dirs.length ? dirs : [dir]).map((found) => ({ dir: found, account }));
    }),
  ];
  const summary = newSummary('copilot-chat', 'Copilot Chat', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, ['.jsonl', '.json'], only);
  // Journals go first, so a session VS Code moved out of a flat file is taken from its journal.
  const files = [...accounts.keys()].filter((file) => SESSION_DIRS.has(path.basename(path.dirname(file))))
    .sort((a, b) => a.endsWith('.json') - b.endsWith('.json'));
  const seen = new Set();
  const copilotHome = env?.COPILOT_HOME ? path.resolve(env.COPILOT_HOME) : path.join(home, '.copilot');
  let done = 0;
  for (const file of files) {
    done++;
    const key = `copilot-chat:${file}`;
    summary.keys.push(key);
    summary.files++;
    const rows = [];
    let fileState;
    try {
      const stat = fs.statSync(file);
      const identity = identityOf(file, stat);
      const previous = state[key];
      if (previous?.identity === identity && previous.size === stat.size && previous.mtimeMs === stat.mtimeMs) continue;
      const root = await readSession(file);
      summary.bytes += stat.size;
      const session = text(root?.sessionId) ?? path.basename(file).replace(/\.jsonl?$/, '');
      // A session that also ran on the Copilot agent host is counted from there, by the Copilot CLI source.
      const onHost = fs.existsSync(path.join(copilotHome, 'session-state', session, 'events.jsonl'));
      const projectName = workspaceProject(file);
      (!onHost && Array.isArray(root?.requests) ? root.requests : []).forEach((req, index) => {
        try {
          const row = toRow(req, index, session, root.creationDate, projectName);
          if (!row || seen.has(row.extId)) return;
          seen.add(row.extId);
          row.account = accounts.get(file) ?? null;
          rows.push(row);
        } catch {
          summary.skipped++;
        }
      });
      fileState = { size: stat.size, mtimeMs: stat.mtimeMs, identity };
    } catch {
      // A file caught mid write keeps its old state and is tried again next run.
      summary.skipped++;
      continue;
    }
    for (const row of rows) {
      summary.rows++;
      if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
    }
    // The file's state goes with its last batch, so a stop part way reads the whole file again next run.
    for (let at = 0; at === 0 || at < rows.length; at += BATCH) {
      const last = at + BATCH >= rows.length;
      await commit({ rows: rows.slice(at, at + BATCH), states: last ? { [key]: fileState } : {}, limits: null });
    }
    onProgress?.({ source: 'copilot-chat', done, total: files.length, bytes: summary.bytes });
  }
  return summary;
}

module.exports = { importCopilotChat };
