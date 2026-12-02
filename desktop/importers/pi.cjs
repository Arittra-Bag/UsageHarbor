'use strict';

// Parts ported from tokscale (https://github.com/junhoyeo/tokscale), MIT License, Copyright (c) 2025 Junho Yeo.

const path = require('node:path');
const { exists, collect, extraRoots, importFiles, iso, count, project, newSummary } = require('./jsonl.cjs');

// Pi and its forks write the same session JSONL, each under its own folder in the home directory on every system.
const TOOLS = [
  { ns: 'pi', client: 'Pi', dirs: [['.pi', 'agent', 'sessions']] },
  { ns: 'pi:omp', client: 'OMP', dirs: [['.omp', 'agent', 'sessions']] },
  { ns: 'pi:prime', client: 'Prime Agent', dirs: [['.prime', 'agent', 'sessions'], ['.prime', 'agent', 'session-artifacts']] },
  {
    ns: 'pi:senpi',
    client: 'Senpi',
    dirs: [['.senpi', 'agent', 'sessions'], ['.omo', 'agent', 'sessions'], ['.omo', 'agent', 'projects'], ['.omo', 'senpi-task', 'children']],
  },
  { ns: 'pi:kimchi', client: 'Kimchi', dirs: [['.config', 'kimchi', 'harness', 'sessions']] },
  { ns: 'pi:gjc', client: 'gajae-code', dirs: [['.gjc', 'agent', 'sessions']] },
].map((tool) => ({ ...tool, dirs: tool.dirs.map((parts) => path.join(...parts)) }));

// Calls billed outside an assistant reply carry their usage at the top of the record. model_usage is OMP's side call.
const USAGE = new Set(['usage', 'model_usage']);
const SUMMARIES = new Set(['compaction', 'branch_summary']);
const TYPES = new Set(['session', 'message', 'model_change', 'session_info', ...USAGE, ...SUMMARIES]);
const DONE = new Set(['stop', 'tooluse', 'tool_use', 'tool_calls', 'tool_call', 'toolcalls', 'length', 'end_turn', 'stop_sequence', 'max_tokens']);

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

// Only the record's own "type" decides, so a head without one is read to be sure.
function wants(head) {
  const type = /"type":"([^"]+)"/.exec(head)?.[1];
  return !type || TYPES.has(type);
}

// A folder named after a parent session's file, `<digit>...T...Z_<id>`, checked without a backtracking regex.
function sessionFolder(name) {
  const zone = name.lastIndexOf('Z_');
  const t = name.indexOf('T', 1);
  return /^\d/.test(name) && t > 0 && t < zone && /^[0-9a-f-]{8,36}$/.test(name.slice(zone + 2));
}

// A file outside every known folder (an added folder read as is) counts as Pi.
function about(file) {
  return {
    tool: TOOLS.find((tool) => tool.dirs.some((rel) => file.includes(path.sep + rel + path.sep))) ?? TOOLS[0],
    // Senpi task children, and OMP subagents kept in a folder named after the parent session's file.
    sub: file.includes(`${path.sep}senpi-task${path.sep}`) || sessionFolder(path.basename(path.dirname(file))),
  };
}

function onLine(line, ctx, emit, { tool, sub }) {
  const type = line.type;
  if (type === 'session') {
    if (text(line.id)) Object.assign(ctx, { session: line.id, project: project(line.cwd), sub: sub || line.rlmDepth > 0 });
    return;
  }
  // No header yet means this is not a session file, such as Prime Agent's subagent catalog.
  if (!ctx.session) return;
  if (type === 'model_change') {
    if (text(line.modelId) && text(line.provider)) Object.assign(ctx, { model: line.modelId, provider: line.provider });
    return;
  }
  if (type === 'session_info') {
    if (typeof line.name === 'string' && line.name.startsWith('subagent-')) ctx.sub = true;
    return;
  }
  const message = type === 'message' && line.message && typeof line.message === 'object' ? line.message : null;
  // Prime Agent counts replies and usage records only, as tokscale does, since its other records are not confirmed as separate calls.
  const extras = tool.ns !== 'pi:prime';
  let from;
  if (message?.role === 'assistant') {
    if (!text(message.model)) return;
    from = message;
    Object.assign(ctx, { model: message.model, provider: text(message.provider) });
  } else if (message?.role === 'toolResult' && extras) from = message;
  else if (USAGE.has(type) || (SUMMARIES.has(type) && extras)) from = line;
  else return;
  const usage = from.usage;
  if (!usage || typeof usage !== 'object') return;
  // input leaves out cache reads and writes in this format. The ledger's input includes them.
  const fresh = count(usage.input) ?? 0;
  const read = count(usage.cacheRead) ?? 0;
  const write = count(usage.cacheWrite) ?? 0;
  const output = count(usage.output) ?? 0;
  // A failed or aborted reply is saved with zero usage.
  if (!(fresh + read + write + output)) return;
  const at = iso(line.timestamp) ?? iso(message?.timestamp || undefined);
  if (!at) throw new Error('timestamp');
  // A usage record without a model is the old form and belongs to the session's current model. Tool results and
  // summaries without one stay in the bucket Pi itself shows as tools and summaries.
  const named = text(from.model);
  const model = named ?? (USAGE.has(type) ? ctx.model ?? null : 'tools/summaries');
  let provider = null;
  if (named) provider = text(from.provider);
  else if (USAGE.has(type)) provider = ctx.provider ?? null;
  // A fork or branch copies earlier records into a new session file, so the id must not depend on the session.
  // OMP reuses a response id on replies that did not finish, so only a finished reply is keyed by it.
  // shortcut: a Prime Agent fork can save a parent reply with its children's usage folded in, and those children count
  // twice when that copy is read before the original. Port tokscale's reconcile_prime_agent_messages if totals drift.
  const response = text(message?.responseId);
  const done = tool.ns !== 'pi:omp' || DONE.has(String(message?.stopReason).trim().toLowerCase());
  const id = text(line.id);
  let extId = `${tool.ns}:${ctx.session}:${at}:${model}:${fresh}-${output}-${read}-${write}`;
  if (response && done) extId = `${tool.ns}:r:${response}`;
  else if (id) extId = `${tool.ns}:${type}:${id}:${at}`;
  emit({
    source: 'pi',
    extId,
    at,
    provider,
    model,
    client: tool.client,
    project: ctx.project ?? null,
    branch: null,
    session: ctx.session,
    endpoint: 'pi',
    status: 200,
    milliseconds: count(message?.durationMs) || null,
    input: fresh + read + write,
    cached: read,
    cacheWrite: write,
    // The 1 hour writes are part of cacheWrite. OMP keeps them under cttl.
    cacheWrite1h: Math.min(count(usage.cacheWrite1h ?? usage.cttl?.ephemeral1h) ?? 0, write),
    output,
    reasoning: count(usage.reasoning),
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: Number.isFinite(usage.cost?.total) && usage.cost.total > 0 ? usage.cost.total : null,
    agent: ctx.sub ? 'subagent' : 'main',
  });
}

async function importPi({ home, env, state, commit, onProgress, only, extra }) {
  const dirs = (base) => TOOLS.flatMap((tool) => tool.dirs.map((rel) => path.join(base, rel)));
  // PI_CODING_AGENT_DIR, which --agent-dir also sets, moves Pi's agent folder (packages/coding-agent/src/config.ts).
  const moved = env?.PI_CODING_AGENT_DIR?.trim();
  const roots = [
    ...(moved ? [{ dir: path.join(path.resolve(moved), 'sessions'), account: null }] : []),
    ...dirs(home).map((dir) => ({ dir, account: null })),
    ...extraRoots(extra, 'pi', dirs),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('pi', 'Pi', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, ['.jsonl'], only);
  const files = new Map([...accounts.keys()].map((file) => [file, about(file)]));
  const source = {
    id: 'pi',
    keyPrefix: 'pi',
    wants,
    newCtx: () => ({}),
    onLine: (line, ctx, emit, file) => onLine(line, ctx, emit, files.get(file)),
  };
  await importFiles({ source, files: [...files.keys()], state, commit, summary, onProgress, accounts });
  return summary;
}

module.exports = { importPi };
