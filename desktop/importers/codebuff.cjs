'use strict';

const path = require('node:path');
const { exists, collect, extraRoots, importJsonFiles, iso, newSummary } = require('./jsonl.cjs');

// Codebuff keeps chats under its old name, ~/.config/manicode (manicode-dev and manicode-staging on other stacks) on
// every system, or FREEBUFF_CONFIG_DIR when set. Each chat is projects/<project>/chats/<chat>/chat-messages.json.
const CHANNELS = ['manicode', 'manicode-dev', 'manicode-staging'];
// Codebuff's public pay as you go price for one credit.
const USD_PER_CREDIT = 0.01;

// The chat file records no tokens and no model, only the credits each finished turn cost, on its 'ai' message.
// Credits sit on that message alone, so 'agent' messages are left out to keep a turn from counting twice.
function toRow(message, index, info) {
  if (message?.variant !== 'ai' || !Number.isFinite(message.credits) || message.credits <= 0) return null;
  const at = iso(message.timestamp);
  if (!at) throw new Error('timestamp');
  return {
    source: 'codebuff',
    extId: `codebuff:${info.session}:${typeof message.id === 'string' && message.id ? message.id : `#${index}`}`,
    at,
    provider: 'codebuff',
    model: null,
    client: 'Codebuff',
    project: info.project,
    branch: null,
    session: info.session,
    endpoint: 'codebuff',
    status: 200,
    milliseconds: null,
    input: null,
    cached: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    output: null,
    reasoning: null,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: message.credits * USD_PER_CREDIT,
    agent: null,
  };
}

async function importCodebuff({ home, env, state, commit, onProgress, only, extra }) {
  const projects = (base) => path.join(base, 'projects');
  const bases = env?.FREEBUFF_CONFIG_DIR ? [env.FREEBUFF_CONFIG_DIR] : CHANNELS.map((name) => path.join(home, '.config', name));
  const roots = [
    ...bases.map((base) => ({ dir: projects(base), account: null })),
    ...extraRoots(extra, 'codebuff', (base) => [projects(base), ...CHANNELS.map((name) => projects(path.join(base, '.config', name)))]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('codebuff', 'Codebuff', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, [`${path.sep}chat-messages.json`, '/chat-messages.json'], only);
  const source = {
    id: 'codebuff',
    keyPrefix: 'codebuff',
    onFile(data, file, emit, skip) {
      const chat = path.dirname(file);
      const folder = path.dirname(path.dirname(chat));
      // Chat ids are start times, so the channel and project keep two chats begun in the same second apart.
      const info = {
        project: path.basename(folder),
        session: [path.basename(path.dirname(path.dirname(folder))), path.basename(folder), path.basename(chat)].join('/'),
      };
      (Array.isArray(data) ? data : []).forEach((message, index) => {
        try {
          const row = toRow(message, index, info);
          if (row) emit(row);
        } catch {
          skip();
        }
      });
    },
  };
  await importJsonFiles({ source, files: [...accounts.keys()], state, commit, summary, onProgress, accounts });
  return summary;
}

module.exports = { importCodebuff };
