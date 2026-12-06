'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { exists, extraRoots, iso, newSummary, BATCH } = require('./jsonl.cjs');
const { toRow } = require('./opencode.cjs');

// Kilo CLI is an OpenCode fork with the same `message` table, in kilo.db or kilo-<channel>.db (splitrail kilo_cli.rs).
// A fork copies earlier messages into its new session under new ids and keeps their times, so messages older than
// their session are skipped when the `session` table is present. Session times come in the same query as each page,
// so a fork committed between pages still has its time.
const SQL = (born) => `SELECT m.id, m.session_id, m.time_updated, m.data, NULL AS directory, ${born ? 's.time_created' : 'NULL'} AS born
  FROM message m${born ? ' LEFT JOIN session s ON s.id = m.session_id' : ''}
  WHERE (m.time_updated > ? OR (m.time_updated = ? AND m.id > ?)) AND json_extract(m.data, '$.role') = 'assistant'
  ORDER BY m.time_updated, m.id LIMIT ?`;
const TABLE = { name: 'message', model: (data) => [data.providerID, data.modelID] };
const DB_NAME = /^kilo(-[^.]+)?\.db$/;

function ms(value) {
  if (!Number.isFinite(value) || value <= 0) return null;
  return value > 1e12 ? value : value * 1000;
}

function databases(dirs) {
  const found = [];
  for (const { dir, account } of dirs) {
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((name) => DB_NAME.test(name)).sort();
    } catch {}
    for (const name of names) {
      const file = path.join(dir, name);
      if (!found.some((db) => db.file === file)) found.push({ file, account });
    }
  }
  return found;
}

function kiloRow(record) {
  const row = toRow(record, TABLE);
  if (!row) return null;
  // The Kilo gateway answers every model, so the vendor prefix on the model id names the provider (tokscale kilocode.rs).
  const vendor = row.provider === 'kilo' && row.model?.includes('/') ? row.model.split('/')[0] : row.provider;
  return { ...row, source: 'kilo-cli', extId: `kilo-cli:${record.id}`, provider: vendor, client: 'Kilo CLI', endpoint: 'kilo-cli' };
}

async function importKiloCli({ home, env, state, commit, onProgress, only, extra }) {
  const base = path.join(env?.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'kilo');
  const dirs = [{ dir: base, account: null }, ...extraRoots(extra, 'kilo-cli', (folder) => [path.join(folder, 'kilo')])]
    .filter((root) => exists(root.dir));
  let dbs = databases(dirs);
  const summary = newSummary('kilo-cli', 'Kilo CLI', dirs.map((root) => root.dir));
  summary.found = dbs.length > 0;
  // A quick run reads a database only when it or its write-ahead log changed.
  if (only) dbs = dbs.filter((db) => only.includes(db.file) || only.includes(`${db.file}-wal`));
  // One database at a time on purpose, so memory stays flat and commits land in order.
  for (const db of dbs) await importDatabase(db, { state, commit, onProgress, summary });
  return summary;
}

async function importDatabase({ file, account }, { state, commit, onProgress, summary }) {
  summary.files++;
  let db;
  let commitError = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'message'").get()) return;
    // Only a database without session times skips the fork check. Any other failure stops before the cursor moves.
    const born = db.prepare("SELECT 1 FROM pragma_table_info('session') WHERE name = 'time_created'").get();
    const key = `kilo-cli:${file}:message`;
    summary.keys.push(key);
    let mark = state[key] || { time: 0, id: '' };
    const page = db.prepare(SQL(born));
    for (let slice = page.all(mark.time, mark.time, mark.id, BATCH); slice.length; slice = page.all(mark.time, mark.time, mark.id, BATCH)) {
      const rows = [];
      for (const record of slice) {
        try {
          const row = kiloRow(record);
          if (!row) continue;
          const start = ms(record.born);
          const created = Date.parse(row.at);
          if (start != null && Number.isFinite(created) && created < start) continue;
          row.account = account;
          rows.push(row);
          if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
        } catch {
          summary.skipped++;
        }
      }
      const last = slice.at(-1);
      mark = { time: last.time_updated, id: last.id };
      summary.rows += rows.length;
      try {
        await commit({ rows, states: { [key]: mark }, limits: null });
      } catch (error) {
        commitError = error;
        throw error;
      }
    }
    onProgress?.({ source: 'kilo-cli', done: 1, total: 1, bytes: 0 });
  } catch {
    // A commit failure is rethrown, a read failure only marks this source as unreadable.
    if (commitError) throw commitError;
    summary.error = 'Could not read the Kilo CLI database.';
  } finally {
    db?.close();
  }
}

module.exports = { importKiloCli };
