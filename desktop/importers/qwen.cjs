'use strict';

const path = require('node:path');
const { exists, collect, extraRoots, importFiles, iso, count, project, newSummary } = require('./jsonl.cjs');

// Qwen Code writes ~/.qwen/projects/<project>/chats/<session>.jsonl, one record per line, the assistant ones with the
// Gemini-style usageMetadata. Only the record's own "type" decides, so a head without one is read to be sure.
function wants(head) {
  const type = /"type":"([^"]+)"/.exec(head)?.[1];
  return !type || type === 'assistant';
}

// promptTokenCount includes cachedContentTokenCount. Thoughts are billed output; when the total shows they are already
// inside candidatesTokenCount they are not added again (the tokscale qwen parser's rule).
function toRow(line, ctx, file) {
  const usage = line.usageMetadata;
  if (line.type !== 'assistant' || !usage || typeof usage !== 'object') return null;
  const at = iso(line.timestamp);
  if (!at) throw new Error('timestamp');
  const prompt = count(usage.promptTokenCount);
  const candidates = count(usage.candidatesTokenCount);
  const thoughts = count(usage.thoughtsTokenCount) ?? 0;
  const total = count(usage.totalTokenCount);
  const inside = thoughts > 0 && total !== null && prompt !== null && candidates !== null && total === prompt + candidates;
  const session = typeof line.sessionId === 'string' && line.sessionId ? line.sessionId : path.basename(file, '.jsonl');
  ctx.n = (ctx.n ?? 0) + 1;
  return {
    source: 'qwen',
    extId: `qwen:${session}:${typeof line.uuid === 'string' && line.uuid ? line.uuid : `#${ctx.n}`}`,
    at,
    provider: 'qwen',
    model: typeof line.model === 'string' ? line.model : null,
    client: 'Qwen Code',
    project: project(line.cwd),
    branch: typeof line.gitBranch === 'string' && line.gitBranch ? line.gitBranch : null,
    session,
    endpoint: 'qwen',
    status: 200,
    milliseconds: null,
    input: prompt,
    cached: count(usage.cachedContentTokenCount) ?? 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    output: candidates === null ? null : candidates + (inside ? 0 : thoughts),
    reasoning: count(usage.thoughtsTokenCount),
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: null,
    agent: null,
  };
}

async function importQwen({ home, env, state, commit, onProgress, only, extra }) {
  const projects = (base) => path.join(base, 'projects');
  // Sessions sit under QWEN_RUNTIME_DIR, else QWEN_HOME, else ~/.qwen (packages/core/src/config/storage.ts).
  const base = env?.QWEN_RUNTIME_DIR?.trim() || env?.QWEN_HOME?.trim();
  const roots = [
    ...(base ? [{ dir: projects(path.resolve(base)), account: null }] : []),
    { dir: projects(path.join(home, '.qwen')), account: null },
    ...extraRoots(extra, 'qwen', (base) => [projects(base), projects(path.join(base, '.qwen'))]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('qwen', 'Qwen Code', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, ['.jsonl'], only);
  for (const file of accounts.keys()) if (path.basename(path.dirname(file)) !== 'chats') accounts.delete(file);
  const source = {
    id: 'qwen',
    keyPrefix: 'qwen',
    wants,
    newCtx: () => ({ n: 0 }),
    onLine(line, ctx, emit, file) {
      const row = toRow(line, ctx, file);
      if (row) emit(row);
    },
  };
  await importFiles({ source, files: [...accounts.keys()], state, commit, summary, onProgress, accounts });
  return summary;
}

module.exports = { importQwen };
