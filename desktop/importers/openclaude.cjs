'use strict';

const path = require('node:path');
const { exists, collect, extraRoots, importFiles, newSummary } = require('./jsonl.cjs');
const { toRow, wants } = require('./claude.cjs');

// OpenClaude is a Claude Code fork that writes the same transcripts to ~/.openclaude/projects/<slug>/<uuid>.jsonl on
// every system. The sibling <uuid>.replay.json files are skipped by the .jsonl filter.
function toOpenClaudeRow(line, file) {
  const message = line.message;
  // Backends other than Anthropic may leave the message id out, so the line uuid keeps the call countable.
  const id = typeof message?.id === 'string' && message.id ? message.id : line.uuid;
  const row = toRow(message && typeof id === 'string' ? { ...line, message: { ...message, id } } : line, file);
  if (!row) return null;
  const session = row.session ?? path.basename(file, '.jsonl');
  // The model id is whatever the routed backend reports, so the provider is unknown.
  return { ...row, source: 'openclaude', extId: `openclaude:${session}:${id}`, provider: null, client: 'OpenClaude',
    session, endpoint: 'openclaude' };
}

async function importOpenClaude({ home, env, state, commit, onProgress, only, extra }) {
  const projects = (base) => path.join(base, 'projects');
  const moved = env?.OPENCLAUDE_CONFIG_DIR?.trim();
  const roots = [
    // OPENCLAUDE_CONFIG_DIR moves the whole folder (src/utils/envUtils.ts).
    ...(moved ? [{ dir: projects(path.resolve(moved)), account: null }] : []),
    { dir: projects(path.join(home, '.openclaude')), account: null },
    ...extraRoots(extra, 'openclaude', (base) => [projects(base), projects(path.join(base, '.openclaude'))]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('openclaude', 'OpenClaude', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, ['.jsonl'], only);
  // One line per content block, each with the same message id and usage, as in Claude Code.
  const seen = new Set();
  const source = {
    id: 'openclaude',
    keyPrefix: 'openclaude',
    wants,
    newCtx: () => ({}),
    onLine(line, ctx, emit, file) {
      const row = toOpenClaudeRow(line, file);
      if (row && !seen.has(row.extId)) {
        seen.add(row.extId);
        emit(row);
      }
    },
  };
  await importFiles({ source, files: [...accounts.keys()], state, commit, summary, onProgress, accounts });
  return summary;
}

module.exports = { importOpenClaude };
