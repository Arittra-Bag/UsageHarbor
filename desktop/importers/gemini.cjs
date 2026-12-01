'use strict';

const path = require('node:path');
const { exists, collect, extraRoots, importFiles, importJsonFiles, iso, count, newSummary } = require('./jsonl.cjs');

// Gemini CLI keeps chats in <home>/.gemini/tmp/<project>/chats/ as one session-*.json per session (older builds) or a
// .jsonl of message records, $set updates and a session header (newer builds). GEMINI_CLI_HOME replaces the home.
// Subagent chats sit one folder deeper, in chats/<parent session id>/<subagent session id>.jsonl.
const tmpDir = (base) => path.join(base, 'tmp');
const isSubagent = (file) => path.basename(path.dirname(path.dirname(file))) === 'chats';

// tokens copy the API's usageMetadata (as the splitrail and tokscale parsers read it): input is the whole prompt with
// cached included, tool is the tool-use prompt, and output excludes thoughts, which are billed as output.
function toRow(message, session, file) {
  const tokens = message?.tokens;
  if (message?.type !== 'gemini' || !tokens || typeof tokens !== 'object' || typeof message.model !== 'string') return null;
  if (typeof message.id !== 'string' || !message.id) throw new Error('id');
  const at = iso(message.timestamp);
  if (!at) throw new Error('timestamp');
  const input = count(tokens.input);
  const output = count(tokens.output);
  const thoughts = count(tokens.thoughts);
  return {
    source: 'gemini',
    extId: `gemini:${session}:${message.id}`,
    at,
    provider: 'google',
    model: message.model,
    client: 'Gemini CLI',
    project: projectOf(file),
    branch: null,
    session,
    endpoint: 'gemini',
    status: 200,
    milliseconds: null,
    input: input === null ? null : input + (count(tokens.tool) ?? 0),
    cached: count(tokens.cached) ?? 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    output: output === null ? null : output + (thoughts ?? 0),
    reasoning: thoughts,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: null,
    agent: isSubagent(file) ? 'subagent' : null,
  };
}

// The folder under tmp is the project's short name, or a SHA-256 of its path on older builds, which names nothing.
function projectOf(file) {
  const chats = isSubagent(file) ? path.dirname(path.dirname(file)) : path.dirname(file);
  const name = path.basename(path.dirname(chats));
  return /^[0-9a-f]{64}$/.test(name) ? null : name || null;
}

const sessionOf = (value, file) => value?.sessionId ?? value?.session_id ?? path.basename(file).replace(/\.jsonl?$/, '');

async function importGemini({ home, env, state, commit, onProgress, only, extra }) {
  const roots = [
    { dir: tmpDir(path.join(path.resolve(env.GEMINI_CLI_HOME || home), '.gemini')), account: null },
    ...extraRoots(extra, 'gemini', (base) => [tmpDir(base), tmpDir(path.join(base, '.gemini'))]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('gemini', 'Gemini CLI', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const all = collect(roots, ['.json', '.jsonl'], only);
  for (const file of all.keys()) if (path.basename(path.dirname(file)) !== 'chats' && !isSubagent(file)) all.delete(file);
  const files = [...all.keys()];
  // A message is rewritten as it streams and again by $set lines: the first copy with tokens counts.
  const seen = new Set();
  const emitOnce = (emit, row) => {
    if (row && !seen.has(row.extId)) {
      seen.add(row.extId);
      emit(row);
    }
  };
  const lines = {
    id: 'gemini',
    keyPrefix: 'gemini',
    wants: () => true,
    newCtx: () => ({ session: null }),
    onLine(line, ctx, emit, file) {
      if (line.sessionId || line.session_id) ctx.session = sessionOf(line, file);
      const session = ctx.session ?? sessionOf(null, file);
      const messages = Array.isArray(line.$set?.messages) ? line.$set.messages : [line];
      for (const message of messages) emitOnce(emit, toRow(message, session, file));
    },
  };
  const whole = {
    id: 'gemini',
    keyPrefix: 'gemini',
    onFile(data, file, emit, skip) {
      const session = sessionOf(data, file);
      for (const message of Array.isArray(data?.messages) ? data.messages : []) {
        try {
          emitOnce(emit, toRow(message, session, file));
        } catch {
          skip();
        }
      }
    },
  };
  await importJsonFiles({ source: whole, files: files.filter((file) => file.endsWith('.json')), state, commit, summary, onProgress, accounts: all });
  await importFiles({ source: lines, files: files.filter((file) => file.endsWith('.jsonl')), state, commit, summary, onProgress, accounts: all });
  return summary;
}

module.exports = { importGemini };
