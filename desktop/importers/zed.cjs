'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { extraRoots, iso, count, project, newSummary, BATCH } = require('./jsonl.cjs');

// Zed keeps each agent thread as one row of threads/threads.db with its data blob as zstd JSON (crates/agent/src/db.rs).
// The thread's cumulative_token_usage is the only complete counter and it only grows. request_token_usage holds just
// the last request of each user message, so it is not read. Each run emits what a thread added since the run before,
// because the ledger keeps the first row of an id and a single growing row per thread would stay at its first value.
// The four counters are disjoint, Anthropic style, in this order.
const FIELDS = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'];
// A thread blob that unpacks to more than this is skipped.
const MAX_THREAD = 64 * 1024 * 1024;

const text = (value) => (typeof value === 'string' && value ? value : null);

// paths::data_dir() in Zed's source. A Flatpak install keeps its data elsewhere and can be added as an extra folder.
function dataDir(home, env, platform) {
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Zed');
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Zed');
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'zed');
}

function parse(record) {
  if (record.data_type !== 'zstd' && record.data_type !== 'json') throw new Error('data_type');
  const raw = Buffer.from(record.data);
  return JSON.parse((record.data_type === 'zstd' ? zlib.zstdDecompressSync(raw, { maxOutputLength: MAX_THREAD }) : raw).toString('utf8'));
}

// State is one entry per database: { threads: { <thread id>: [updated_at, input, output, cache read, cache write] } }.
async function importDb({ file, account }, { state, commit, summary }) {
  summary.files++;
  const key = `zed:${file}`;
  summary.keys.push(key);
  let db;
  let commitError = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map((column) => column.name));
    if (!['id', 'updated_at', 'data_type', 'data'].every((name) => columns.has(name))) throw new Error('threads');
    // Older databases lack the columns Zed added later.
    const optional = (name) => (columns.has(name) ? name : 'NULL');
    const read = db.prepare(`SELECT data_type, data, ${optional('parent_id')} AS parent_id, ${optional('folder_paths')} AS folder_paths
      FROM threads WHERE id = ?`);
    const list = db.prepare('SELECT id, updated_at FROM threads ORDER BY updated_at, id').all();
    const saved = state[key]?.threads && typeof state[key].threads === 'object' ? state[key].threads : {};
    // Threads not reached yet keep their saved totals, so a run that stops part way never counts them from zero again.
    const threads = Object.fromEntries(list.filter(({ id }) => Array.isArray(saved[id])).map(({ id }) => [id, saved[id]]));
    let rows = [];
    let dirty = false;
    const save = () => {
      const batch = { rows, states: { [key]: { threads } }, limits: null };
      rows = [];
      dirty = false;
      return Promise.resolve(commit(batch)).catch((error) => {
        commitError = error;
        throw error;
      });
    };
    for (const { id, updated_at: updatedAt } of list) {
      const before = threads[id];
      if (before?.[0] === updatedAt) continue;
      try {
        const at = iso(updatedAt);
        if (!at) throw new Error('updated_at');
        const record = read.get(id);
        const thread = parse(record);
        const totals = FIELDS.map((name) => count(thread.cumulative_token_usage?.[name]) ?? 0);
        const from = totals.map((total, index) => count(before?.[index + 1]) ?? 0);
        const [fresh, output, cached, cacheWrite] = totals.map((total, index) => Math.max(0, total - from[index]));
        threads[id] = [updatedAt, ...totals];
        dirty = true;
        // A thread imported from a shared link carries tokens someone else spent. Only what it adds here is counted.
        if ((thread.imported === true && !before) || fresh + output + cached + cacheWrite === 0) continue;
        // The id names the totals this step grew from, not the ones reached, so a lost state gives the first id again.
        rows.push({
          source: 'zed', extId: `zed:${id}:${from.join('.')}`, at, provider: text(thread.model?.provider) ?? 'zed',
          model: text(thread.model?.model), client: 'Zed', project: project(text(record.folder_paths)?.split('\n')[0]), branch: null,
          session: id, endpoint: 'zed', status: 200, milliseconds: null, input: fresh + cached + cacheWrite, cached, cacheWrite,
          cacheWrite1h: 0, output, reasoning: null, speed: null, geo: null, keyHint: null, knownCost: null,
          agent: record.parent_id || thread.subagent_context ? 'subagent' : 'main', granularity: 'session', account,
        });
        summary.rows++;
        if (!summary.lastAt || at > summary.lastAt) summary.lastAt = at;
      } catch {
        summary.skipped++;
      }
      if (rows.length >= BATCH) await save();
    }
    if (dirty) await save();
  } catch {
    // A commit failure is rethrown, a read failure only marks this source as unreadable.
    if (commitError) throw commitError;
    summary.error = 'Could not read the Zed threads database.';
  } finally {
    db?.close();
  }
}

async function importZed({ home, env, platform, state, commit, only, extra }) {
  const dirs = [
    { dir: path.join(dataDir(home, env, platform), 'threads'), account: null },
    ...extraRoots(extra, 'zed', (base) => [path.join(base, 'threads')]),
  ];
  const stores = dirs.map(({ dir, account }) => ({ file: path.join(dir, 'threads.db'), account })).filter((store) => fs.existsSync(store.file));
  const summary = newSummary('zed', 'Zed', stores.map((store) => store.file));
  summary.found = stores.length > 0;
  for (const store of stores) {
    if (!only || only.includes(store.file) || only.includes(`${store.file}-wal`)) await importDb(store, { state, commit, summary });
  }
  return summary;
}

module.exports = { importZed };
