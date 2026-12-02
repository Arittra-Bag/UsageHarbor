'use strict';

// Parts ported from CodeBurn (https://github.com/getagentseal/codeburn), MIT License, Copyright (c) 2026 AgentSeal.
const path = require('node:path');
const { exists, collect, extraRoots, importJsonFiles, iso, count, newSummary } = require('./jsonl.cjs');

// Amp keeps one JSON file per thread under <data>/threads, where <data> is $AMP_DATA_DIR (a comma separated list)
// or ~/.local/share/amp. usageLedger.events holds one entry per billed request.
function dataDirs(home, env) {
  const listed = (env.AMP_DATA_DIR || '').split(',').map((dir) => dir.trim()).filter(Boolean);
  return listed.length ? listed.map((dir) => path.resolve(dir)) : [path.join(home, '.local', 'share', 'amp')];
}

// Cache tokens are not on the event but on the assistant message it billed for (toMessageId to messageId).
function cacheByMessage(messages) {
  const byId = new Map();
  for (const message of messages) {
    if (message?.role === 'assistant' && Number.isInteger(message.messageId) && message.usage) {
      byId.set(message.messageId, { read: count(message.usage.cacheReadInputTokens) ?? 0, write: count(message.usage.cacheCreationInputTokens) ?? 0 });
    }
  }
  return byId;
}

function toRow(event, index, thread, cache) {
  const tokens = event?.tokens;
  if (!tokens || typeof tokens !== 'object') return null;
  const at = iso(event.timestamp);
  if (!at) throw new Error('timestamp');
  const fresh = count(tokens.input) ?? 0;
  const { read, write } = cache.get(event.toMessageId) ?? { read: 0, write: 0 };
  // Whatever tokens.total holds beyond the parts is billed as output, as the CodeBurn and ccusage parsers count it.
  const output = (count(tokens.output) ?? 0) + Math.max(0, (count(tokens.total) ?? 0) - fresh - (count(tokens.output) ?? 0) - read - write);
  let id = `#${index}`;
  if (typeof event.id === 'string' && event.id) id = event.id;
  else if (Number.isFinite(event.id)) id = String(event.id);
  return {
    source: 'amp',
    extId: `amp:${thread}:${id}`,
    at,
    provider: 'amp',
    model: typeof event.model === 'string' && event.model ? event.model : null,
    client: 'Amp',
    project: null,
    branch: null,
    session: thread,
    endpoint: 'amp',
    status: 200,
    milliseconds: null,
    input: fresh + read + write,
    cached: read,
    cacheWrite: write,
    cacheWrite1h: 0,
    output,
    reasoning: null,
    speed: null,
    geo: null,
    keyHint: null,
    // Amp meters in credits, not dollars, and records no USD cost.
    knownCost: null,
    agent: null,
  };
}

async function importAmp({ home, env, state, commit, onProgress, only, extra }) {
  const threads = (base) => path.join(base, 'threads');
  const roots = [
    ...dataDirs(home, env || {}).map(threads).filter(exists).map((dir) => ({ dir, account: null })),
    ...extraRoots(extra, 'amp', (base) => [threads(base)]),
  ];
  const summary = newSummary('amp', 'Amp', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, ['.json'], only);
  // Only thread files. An added folder without a threads folder must never lead to Amp's secrets.json.
  const threadRoots = roots.filter((root) => path.basename(root.dir) === 'threads');
  for (const file of accounts.keys()) if (!threadRoots.some((root) => file.startsWith(root.dir + path.sep))) accounts.delete(file);
  const source = {
    id: 'amp',
    keyPrefix: 'amp',
    onFile(data, file, emit, skip) {
      const thread = typeof data?.id === 'string' && data.id ? data.id : path.basename(file, '.json');
      const events = Array.isArray(data?.usageLedger?.events) ? data.usageLedger.events : [];
      const cache = cacheByMessage(Array.isArray(data?.messages) ? data.messages : []);
      events.forEach((event, index) => {
        try {
          const row = toRow(event, index, thread, cache);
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

module.exports = { importAmp };
