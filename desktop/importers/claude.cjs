'use strict';

const path = require('node:path');
const { listFiles, exists, importFiles, iso, count, project, newSummary } = require('./jsonl.cjs');

function claudeRoots(home, env) {
  const roots = [];
  for (const dir of String(env.CLAUDE_CONFIG_DIR || '').split(',')) {
    if (dir.trim()) roots.push(path.join(dir.trim(), 'projects'));
  }
  roots.push(path.join(home, '.claude', 'projects'), path.join(home, '.config', 'claude', 'projects'));
  return [...new Set(roots.map((root) => path.resolve(root)))];
}

// "type":"assistant" sits after the message in current lines, and "role":"assistant" opens the message.
// Checked on 218k real lines: every usage line matches one of them in its first 300 bytes.
function wants(head) {
  return head.includes('"role":"assistant"') || head.includes('"type":"assistant"');
}

function toRow(line) {
  const message = line.message;
  const usage = message?.usage;
  if (line.type !== 'assistant' || !usage || typeof message.id !== 'string' || !message.id) return null;
  if (message.model === '<synthetic>') return null;
  const at = iso(line.timestamp);
  if (!at) throw new Error('timestamp');
  const fresh = count(usage.input_tokens);
  const read = count(usage.cache_read_input_tokens) ?? 0;
  const write = count(usage.cache_creation_input_tokens) ?? 0;
  return {
    source: 'claude-code',
    extId: message.id,
    at,
    provider: 'anthropic',
    model: typeof message.model === 'string' ? message.model : null,
    client: 'Claude Code',
    project: project(line.cwd),
    branch: typeof line.gitBranch === 'string' && line.gitBranch ? line.gitBranch : null,
    session: typeof line.sessionId === 'string' ? line.sessionId : null,
    endpoint: 'claude-code',
    status: 200,
    milliseconds: null,
    input: fresh === null ? null : fresh + read + write,
    cached: read,
    cacheWrite: write,
    cacheWrite1h: count(usage.cache_creation?.ephemeral_1h_input_tokens) ?? 0,
    output: count(usage.output_tokens),
    reasoning: count(usage.output_tokens_details?.thinking_tokens),
    speed: usage.speed === 'fast' ? 'fast' : null,
    geo: usage.inference_geo === 'us' ? 'us' : null,
    keyHint: null,
    knownCost: null,
  };
}

async function importClaude({ home, env, state, commit, onProgress }) {
  const roots = claudeRoots(home, env).filter(exists);
  const summary = newSummary('claude-code', 'Claude Code', roots);
  summary.found = roots.length > 0;
  const files = [...new Set(roots.flatMap((root) => listFiles(root, ['.jsonl'])))];
  // Claude Code writes one line per content block, each with the same message id and usage.
  const seen = new Set();
  const source = {
    id: 'claude-code',
    keyPrefix: 'claude',
    wants,
    newCtx: () => ({}),
    onLine(line, ctx, emit) {
      const row = toRow(line);
      if (row && !seen.has(row.extId)) {
        seen.add(row.extId);
        emit(row);
      }
    },
  };
  await importFiles({ source, files, state, commit, summary, onProgress });
  return summary;
}

module.exports = { importClaude, claudeRoots, toRow, wants };
