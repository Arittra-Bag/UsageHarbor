'use strict';
// Parts ported from tokscale (https://github.com/junhoyeo/tokscale), MIT License, Copyright (c) 2025 Junho Yeo.

const fs = require('node:fs');
const path = require('node:path');
const { exists, collect, extraRoots, importJsonFiles, iso, count, newSummary } = require('./jsonl.cjs');

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const total = (usage) => ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']
  .reduce((sum, key) => sum + (count(usage?.[key]) ?? 0), 0);

// Auggie rewrites ~/.augment/sessions/<session>.json in place. Each completed turn of chatHistory carries one
// token_usage on a response node, with input and the cache buckets already disjoint. An unfinished turn can hold a
// partial count, so only completed turns are read. The last usage node wins in case the totals are cumulative.
function toRow(turn, index, info) {
  if (turn?.completed !== true) return null;
  const exchange = turn.exchange;
  const usage = (Array.isArray(exchange?.response_nodes) ? exchange.response_nodes : [])
    .map((node) => node?.token_usage).findLast((entry) => total(entry) > 0);
  if (!usage) return null;
  // The format has no start time, so a turn without finishedAt takes the file's modified time.
  const at = iso(turn.finishedAt) ?? iso(info.mtimeMs());
  if (!at) throw new Error('finishedAt');
  const request = text(exchange.request_id);
  const sequence = turn.sequenceId === null || turn.sequenceId === undefined ? '' : String(turn.sequenceId);
  // The ledger's input is the whole prompt, so the disjoint cache buckets are added back.
  const input = count(usage.input_tokens);
  const cached = count(usage.cache_read_input_tokens) ?? 0;
  const cacheWrite = count(usage.cache_creation_input_tokens) ?? 0;
  let tail = 'turn:' + index;
  if (request) tail = 'req:' + request;
  else if (sequence) tail = 'seq:' + sequence;
  return {
    source: 'augment',
    extId: `augment:${info.session}:${tail}`,
    at,
    provider: 'augment',
    model: text(exchange.model_id) ?? info.model,
    client: 'Augment',
    project: null,
    branch: null,
    session: info.session,
    endpoint: 'augment',
    status: 200,
    milliseconds: null,
    input: input === null ? null : input + cached + cacheWrite,
    cached,
    cacheWrite,
    cacheWrite1h: 0,
    output: count(usage.output_tokens),
    reasoning: null,
    speed: null,
    geo: null,
    keyHint: null,
    // Augment bills in credits, which are not dollars, so no cost is taken from the file.
    knownCost: null,
    agent: null,
    via: 'cli',
    seat: null,
  };
}

async function importAugment({ home, state, commit, onProgress, only, extra }) {
  const roots = [
    { dir: path.join(home, '.augment', 'sessions'), account: null },
    ...extraRoots(extra, 'augment', (base) => [path.join(base, 'sessions'), path.join(base, '.augment', 'sessions')]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('augment', 'Augment', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, ['.json'], only);
  // Session files sit directly in a sessions folder. Anything else, such as the session.json login file an added
  // folder may hold, is never read.
  for (const file of accounts.keys()) {
    if (!roots.some((root) => root.dir === path.dirname(file)) || path.basename(path.dirname(file)) !== 'sessions') accounts.delete(file);
  }
  const source = {
    id: 'augment',
    keyPrefix: 'augment',
    onFile(data, file, emit, skip) {
      const info = {
        session: text(data?.sessionId) ?? path.basename(file, '.json'),
        model: text(data?.agentState?.modelId),
        mtimeMs: () => fs.statSync(file).mtimeMs,
      };
      (Array.isArray(data?.chatHistory) ? data.chatHistory : []).forEach((turn, index) => {
        try {
          const row = toRow(turn, index, info);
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

module.exports = { importAugment };
