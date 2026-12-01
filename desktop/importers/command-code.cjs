'use strict';

const path = require('node:path');
const { exists, collect, extraRoots, importFiles, iso, count, project, newSummary } = require('./jsonl.cjs');

// Command Code writes ~/.commandcode/projects/<slug>/<session>.jsonl on every system: a session header line, then
// message lines. Only user lines are dropped unread, so the header (cwd) and model_change lines still reach onLine.
function wants(head) {
  return /"role":"([^"]+)"/.exec(head)?.[1] !== 'user';
}

// inputTokens already includes cacheReadTokens: fitting costUsd from CodeBurn's redacted transcripts against the raw
// counts gives cache reads a negative rate, which only an inclusive count explains. Cache writes are taken as billed
// on top, as CodeBurn does.
function toRow(line, ctx) {
  if (line.type === 'session') {
    if (typeof line.id === 'string' && line.id) ctx.session = line.id;
    if (typeof line.cwd === 'string') ctx.cwd = line.cwd;
    return null;
  }
  if (line.type === 'model_change' && typeof line.model === 'string') ctx.model = line.model;
  const usage = line.usage;
  if (line.type !== 'message' || line.message?.role !== 'assistant' || !usage || typeof usage !== 'object') return null;
  const input = count(usage.inputTokens);
  const output = count(usage.outputTokens);
  const read = count(usage.cacheReadTokens) ?? 0;
  const write = count(usage.cacheWriteTokens) ?? 0;
  // The CLI seeds every bucket with 0 and keeps that when the provider reports nothing.
  if (!input && !output && !read && !write) return null;
  const at = iso(line.timestamp);
  if (!at) throw new Error('timestamp');
  const model = typeof line.model === 'string' && line.model ? line.model : ctx.model ?? null;
  // Forks copy the parent's lines verbatim, so the message uuid, not the session, keeps a call counted once.
  const id = line.message.meta?.messageId;
  return {
    source: 'command-code',
    extId: `command-code:${typeof id === 'string' && id ? id : `${ctx.session}:${line.id}`}`,
    at,
    provider: model?.includes('/') ? model.split('/')[0] : 'command-code',
    model,
    client: 'Command Code',
    project: project(ctx.cwd),
    branch: null,
    session: ctx.session,
    endpoint: 'command-code',
    status: 200,
    milliseconds: null,
    input: input === null ? null : Math.max(input, read) + write,
    cached: read,
    cacheWrite: write,
    cacheWrite1h: 0,
    output,
    reasoning: null,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: Number.isFinite(usage.costUsd) && usage.costUsd >= 0 ? usage.costUsd : null,
    agent: null,
  };
}

async function importCommandCode({ home, state, commit, onProgress, only, extra }) {
  const projects = (base) => path.join(base, 'projects');
  const roots = [
    { dir: projects(path.join(home, '.commandcode')), account: null },
    ...extraRoots(extra, 'command-code', (base) => [projects(base), projects(path.join(base, '.commandcode'))]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('command-code', 'Command Code', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, ['.jsonl'], only);
  // <session>.jsonl only. Sidecars such as <session>.checkpoints.jsonl and <session>.prompts.jsonl hold no usage.
  for (const file of accounts.keys()) if (!/^[^.]+\.jsonl$/.test(path.basename(file))) accounts.delete(file);
  const source = {
    id: 'command-code',
    keyPrefix: 'command-code',
    wants,
    newCtx: () => ({ session: null, cwd: null, model: null }),
    onLine(line, ctx, emit, file) {
      ctx.session ??= path.basename(file, '.jsonl');
      const row = toRow(line, ctx);
      if (row) emit(row);
    },
  };
  await importFiles({ source, files: [...accounts.keys()], state, commit, summary, onProgress, accounts });
  return summary;
}

module.exports = { importCommandCode };
