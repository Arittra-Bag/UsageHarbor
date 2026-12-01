'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { exists, collect, extraRoots, importJsonFiles, iso, count, newSummary } = require('./jsonl.cjs');

// IBM Bob keeps Cline-format task history under <app data>/IBM Bob/User/globalStorage/ibm.bob-code/tasks/<task>/.
// Preview builds used the Bob-IDE folder name (CodeBurn docs/providers/ibm-bob.md).
function taskRoots(home, env, platform) {
  let base = env.XDG_CONFIG_HOME || path.join(home, '.config');
  if (platform === 'darwin') base = path.join(home, 'Library', 'Application Support');
  else if (platform === 'win32') base = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  return ['IBM Bob', 'Bob-IDE'].map((app) => path.join(base, app, 'User', 'globalStorage', 'ibm.bob-code', 'tasks'));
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

// shortcut: tokensIn is read as Cline's disjoint count, as CodeBurn does. Switch to gross if Bob proves Roo-based.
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
  const model = entry.modelInfo?.modelId || info.model();
  return {
    source: 'ibm-bob',
    extId: `ibm-bob:${info.task}:${entry.ts}`,
    at,
    provider: entry.modelInfo?.providerId || 'ibm',
    model: typeof model === 'string' ? model : null,
    client: 'IBM Bob',
    project: null,
    branch: null,
    session: info.task,
    endpoint: 'ibm-bob',
    status: 200,
    milliseconds: null,
    input: tokensIn === null ? null : tokensIn + reads + writes,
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

async function importIbmBob({ home, env, platform, state, commit, onProgress, only, extra }) {
  const roots = [
    ...taskRoots(home, env || {}, platform).filter(exists).map((dir) => ({ dir, account: null })),
    // An extra folder may be the app's data folder, its User folder, the extension's folder or its tasks folder.
    ...extraRoots(extra, 'ibm-bob', (base) => [
      path.join(base, 'User', 'globalStorage', 'ibm.bob-code', 'tasks'),
      path.join(base, 'globalStorage', 'ibm.bob-code', 'tasks'),
      path.join(base, 'tasks'),
    ]),
  ];
  const summary = newSummary('ibm-bob', 'IBM Bob', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, [`${path.sep}ui_messages.json`, '/ui_messages.json'], only);
  const source = {
    id: 'ibm-bob',
    keyPrefix: 'ibm-bob',
    onFile(data, file, emit, skip) {
      let model;
      const info = {
        task: path.basename(path.dirname(file)),
        model: () => {
          if (model === undefined) model = historyModel(file);
          return model;
        },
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

module.exports = { importIbmBob };
