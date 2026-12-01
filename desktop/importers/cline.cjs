'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { exists, collect, extraRoots, importJsonFiles, iso, count, newSummary } = require('./jsonl.cjs');

const EXTENSIONS = { 'saoudrizwan.claude-dev': 'Cline', 'rooveterinaryinc.roo-cline': 'Roo Code', 'kilocode.kilo-code': 'Kilo Code' };
const EDITORS = ['Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf'];
// Roo 3.29.5 (released 2025-11-01, which Kilo Code shares) started saving tokensIn with the cache buckets included.
// Before it only the OpenAI protocol did. Cline keeps the three disjoint (tokscale roocode.rs explains both).
const GROSS_FROM = Date.parse('2025-11-02T00:00:00Z');

function userDirs(home, env, platform) {
  const base = platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
    : platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
      : env.XDG_CONFIG_HOME || path.join(home, '.config');
  return EDITORS.map((editor) => path.join(base, editor, 'User'));
}

const taskDirs = (user) => Object.keys(EXTENSIONS).map((id) => path.join(user, 'globalStorage', id, 'tasks'));

function extensionOf(file) {
  // Own keys only, so a folder named like an Object property (constructor) is never taken for an extension.
  return file.split(/[\\/]/).find((part) => Object.hasOwn(EXTENSIONS, part.toLowerCase()))?.toLowerCase() ?? 'saoudrizwan.claude-dev';
}

// Older entries name no model, so the last <model> tag of the task's environment details stands in for them.
function historyModel(file) {
  try {
    const text = fs.readFileSync(path.join(path.dirname(file), 'api_conversation_history.json'), 'utf8');
    const tags = [...text.matchAll(/<model>([^<]{1,200})<\/model>/g)];
    return tags.length ? tags.at(-1)[1].trim() || null : null;
  } catch {
    return null;
  }
}

function toRow(entry, info) {
  if (entry?.type !== 'say' || entry.say !== 'api_req_started' || typeof entry.text !== 'string') return null;
  const request = JSON.parse(entry.text);
  const tokensIn = count(request.tokensIn);
  const tokensOut = count(request.tokensOut);
  // The entry is written when the request starts and filled in when it ends.
  if (tokensIn === null && tokensOut === null) return null;
  const at = iso(entry.ts);
  if (!at) throw new Error('ts');
  const reads = count(request.cacheReads) ?? 0;
  const writes = count(request.cacheWrites) ?? 0;
  const protocol = typeof request.apiProtocol === 'string' ? request.apiProtocol.trim() : '';
  const gross = info.extension !== 'saoudrizwan.claude-dev'
    && (Date.parse(at) >= GROSS_FROM || protocol.split('/').at(-1).toLowerCase() === 'openai');
  const model = entry.modelInfo?.modelId || info.model();
  // A routed protocol (bedrock/anthropic) names who served the call; a bare one only names the wire format.
  const provider = (protocol.includes('/') && protocol) || entry.modelInfo?.providerId
    || (typeof model === 'string' && model.includes('/') ? model.split('/')[0] : null) || protocol || null;
  return {
    source: 'cline',
    extId: `cline:${info.extension}:${info.task}:${entry.ts}`,
    at,
    provider,
    model: typeof model === 'string' ? model : null,
    client: EXTENSIONS[info.extension],
    project: null,
    branch: null,
    session: info.task,
    endpoint: 'cline',
    status: 200,
    milliseconds: null,
    input: tokensIn === null ? null : gross ? tokensIn : tokensIn + reads + writes,
    cached: reads,
    cacheWrite: writes,
    cacheWrite1h: 0,
    output: tokensOut,
    reasoning: null,
    speed: null,
    geo: null,
    keyHint: null,
    knownCost: Number.isFinite(request.cost) && request.cost > 0 ? request.cost : null,
    agent: null,
  };
}

async function importCline({ home, env, platform, state, commit, onProgress, only, extra }) {
  const roots = [
    ...userDirs(home, env, platform).flatMap(taskDirs).filter(exists).map((dir) => ({ dir, account: null })),
    // An extra folder may be an editor's User folder, its globalStorage, or one extension's folder.
    ...extraRoots(extra, 'cline', (base) => [...taskDirs(base), ...taskDirs(path.dirname(base)), path.join(base, 'tasks')]),
  ];
  const summary = newSummary('cline', 'Cline, Roo Code, Kilo Code', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, [`${path.sep}ui_messages.json`, '/ui_messages.json'], only);
  const source = {
    id: 'cline',
    keyPrefix: 'cline',
    onFile(data, file, emit, skip) {
      let model;
      const info = {
        extension: extensionOf(file),
        task: path.basename(path.dirname(file)),
        model: () => (model === undefined ? (model = historyModel(file)) : model),
      };
      for (const entry of Array.isArray(data) ? data : []) {
        try {
          const row = toRow(entry, info);
          if (row) emit(row);
        } catch {
          skip();
        }
      }
    },
  };
  await importJsonFiles({ source, files: [...accounts.keys()], state, commit, summary, onProgress, accounts });
  return summary;
}

module.exports = { importCline };
