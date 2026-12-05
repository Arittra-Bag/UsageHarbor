'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { importClaude } = require('../desktop/importers/claude.cjs');
const { openLedger } = require('../desktop/ledger.cjs');
const query = require('../desktop/query.cjs');

function executable() {
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    try {
      const file = fs.realpathSync(path.resolve(dir, 'ccusage'));
      fs.accessSync(file, fs.constants.X_OK);
      if (['/usr/', '/opt/'].some(root => file.startsWith(root))) return file;
    } catch { /* Try the next PATH entry. */ }
  }
  return null;
}

function differences(harbor, other) {
  const days = new Set([...harbor.map(row => row.day), ...other.map(row => row.date)]);
  const fields = ['inputTokens', 'outputTokens', 'cacheCreationTokens', 'cacheReadTokens', 'totalCost'];
  return [...days].sort().flatMap(day => {
    const a = harbor.find(row => row.day === day);
    const b = other.find(row => row.date === day);
    if (b && fields.some(field => !Number.isFinite(b[field]))) throw new Error(`Invalid ccusage report for ${day}`);
    return fields.flatMap(field => {
      const left = a?.[field] ?? 0, right = b?.[field] ?? 0;
      if (!Number.isFinite(left) || !Number.isFinite(right)) throw new Error(`Invalid ${field} for ${day}`);
      return Math.abs(left - right) > (field === 'totalCost' ? 0.000001 : 0) ? [{ day, field, harbor: left, ccusage: right }] : [];
    });
  });
}

async function run() {
  const tool = executable();
  if (!tool || process.platform !== 'darwin' || !fs.existsSync('/usr/bin/sandbox-exec')) {
    console.log('Skipped: ccusage on a system PATH and macOS sandbox-exec are required.');
    return null;
  }
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-parity-')));
  try {
    const folder = path.join(home, '.claude', 'projects', 'fixture');
    fs.mkdirSync(folder, { recursive: true });
    const lines = [
      ['2026-12-01T12:00:00.000Z', 'msg_fixture_1', 1000, 200, 300, 50],
      ['2026-12-02T12:00:00.000Z', 'msg_fixture_2', 500, 100, 400, 70],
    ].map(([timestamp, id, input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens]) => JSON.stringify({
      type: 'assistant', timestamp, sessionId: 'fixture-session', requestId: id,
      message: { id, role: 'assistant', model: 'claude-sonnet-4-20250514', usage: { input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens } },
    })).join('\n') + '\n';
    fs.writeFileSync(path.join(folder, 'fixture.jsonl'), lines);
    const ledger = openLedger(path.join(home, 'usage.sqlite'));
    try { await importClaude({ home, env: {}, state: {}, commit: batch => ledger.commitImport(batch) }); }
    finally { ledger.close(); }
    const db = query.open(home);
    let harbor;
    const previousZone = process.env.TZ;
    process.env.TZ = 'UTC';
    try {
      const writes = new Map(db.prepare("SELECT substr(at, 1, 10) AS day, sum(cache_write) AS total FROM calls GROUP BY day").all().map(row => [row.day, row.total]));
      harbor = query.daily(db).map(row => {
        if (row.cost === null) throw new Error(`Unpriced usage on ${row.day}`);
        const cacheCreationTokens = writes.get(row.day);
        return { day: row.day, inputTokens: row.input - row.cached - cacheCreationTokens, outputTokens: row.output,
          cacheCreationTokens, cacheReadTokens: row.cached, totalCost: row.cost };
      });
    } finally {
      db.close();
      if (previousZone === undefined) delete process.env.TZ; else process.env.TZ = previousZone;
    }
    const profile = `(version 1) (deny default) (allow process*) (allow sysctl-read) (allow file-read* (subpath "/usr") (subpath "/System") (subpath "/opt") (subpath "/bin") (subpath "/private/etc") (subpath "/dev") (subpath ${JSON.stringify(home)})) (allow file-write* (subpath ${JSON.stringify(home)}) (literal "/dev/null")) (deny network*)`;
    const result = spawnSync('/usr/bin/sandbox-exec', ['-p', profile, tool, 'daily', '--json', '--offline'], {
      cwd: home, encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024,
      env: { HOME: home, USERPROFILE: home, TMPDIR: home, PATH: '/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin', TZ: 'UTC', NO_COLOR: '1' },
    });
    if (result.error || result.status !== 0) throw new Error(`ccusage failed: ${result.error?.message || result.stderr || result.status}`);
    const report = JSON.parse(result.stdout);
    if (!Array.isArray(report.daily) || report.daily.length !== 2 || harbor.length !== 2 ||
        new Set(report.daily.map(row => row.date)).size !== 2) throw new Error('Expected two daily reports.');
    const diff = differences(harbor, report.daily);
    console.log(diff.length ? JSON.stringify(diff, null, 2) : 'Synthetic daily totals match.');
    return diff;
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
}

if (require.main === module) run().then(diff => { if (diff?.length) process.exitCode = 1; }).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { executable, differences, run };
