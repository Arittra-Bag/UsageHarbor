'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { importClaude } = require('../desktop/importers/claude.cjs');
const { openLedger } = require('../desktop/ledger.cjs');
const { createPricer } = require('../desktop/pricing.cjs');
const query = require('../desktop/query.cjs');
const CCUSAGE_VERSION = '20.1.2';

function validateVersion(result) {
  if (result.error || result.status !== 0) throw new Error('Could not verify ccusage version in the offline sandbox.');
  if (result.stdout.trim() !== `ccusage ${CCUSAGE_VERSION}`) throw new Error(`Expected ccusage version ${CCUSAGE_VERSION}.`);
}

function pinnedDaily(execute) {
  validateVersion(execute(['--version']));
  return execute(['daily', '--json', '--offline', '--timezone', 'UTC']);
}

function availability({ binary = process.env.CCUSAGE_BIN, platform = process.platform, sandbox = '/usr/bin/sandbox-exec' } = {}) {
  if (!binary) return { reason: 'ccusage was not specified with --ccusage or CCUSAGE_BIN' };
  let tool;
  try { tool = fs.realpathSync(binary); }
  catch { return { reason: `specified ccusage executable does not exist: ${binary}`, error: true }; }
  if (!fs.statSync(tool).isFile()) return { reason: `specified ccusage path is not a file: ${binary}`, error: true };
  try { fs.accessSync(tool, fs.constants.X_OK); }
  catch { return { reason: `specified ccusage path is not executable: ${binary}`, error: true }; }
  if (platform !== 'darwin') return { reason: 'offline isolation is only supported on macOS' };
  try {
    fs.accessSync(sandbox, fs.constants.X_OK);
    return { tool };
  } catch { return { reason: 'macOS sandbox-exec is unavailable' }; }
}

function selectedBinary(args, env = process.env) {
  if (!args.length) return env.CCUSAGE_BIN;
  if (args.length !== 2 || args[0] !== '--ccusage' || !args[1] || args[1].startsWith('-')) throw new Error('Usage: node scripts/parity-ccusage.cjs [--ccusage <path>]');
  return args[1];
}

function differences(harbor, other) {
  const days = new Set([...harbor.map(row => row.day), ...other.map(row => row.date)]);
  const fields = ['inputTokens', 'outputTokens', 'cacheCreationTokens', 'cacheReadTokens', 'totalCost'];
  return [...days].sort((a, b) => a.localeCompare(b)).flatMap(day => {
    const a = harbor.find(row => row.day === day);
    const b = other.find(row => row.date === day);
    if (b && fields.some(field => !Number.isFinite(b[field]))) throw new Error(`Invalid ccusage report for ${day}`);
    return fields.flatMap(field => {
      const left = a?.[field] ?? 0, right = b?.[field] ?? 0;
      if (!Number.isFinite(left) || !Number.isFinite(right)) throw new Error(`Invalid ${field} for ${day}`);
      const tolerance = field === 'totalCost' ? 0.000001 : 0;
      return Math.abs(left - right) > tolerance ? [{ day, field, harbor: left, ccusage: right }] : [];
    });
  });
}

function normalizeDaily(rows) {
  if (!Array.isArray(rows)) throw new Error('Invalid daily report.');
  const days = new Set();
  return rows.map(row => {
    const day = row?.date ?? row?.period;
    if (row?.date !== undefined && row?.period !== undefined && row.date !== row.period) throw new Error('Conflicting daily dates.');
    const parsed = typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00.000Z`) : Number.NaN;
    if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== day) throw new Error('Invalid daily date.');
    if (days.has(day)) throw new Error('Duplicate daily date.');
    days.add(day);
    return { ...row, date: day };
  });
}

function harborDaily(db) {
  const previousZone = process.env.TZ;
  process.env.TZ = 'UTC';
  try {
    const writes = new Map(db.prepare(`SELECT substr(at, 1, 10) AS day, source, model, sum(cache_write) AS total,
      count(*) - count(cache_write) AS missing,
      sum(CASE WHEN cache_write < 0 OR cache_write_1h < 0 OR cache_write_1h > cache_write OR cached + cache_write > input THEN 1 ELSE 0 END) AS inconsistent FROM calls
      WHERE input IS NOT NULL OR output IS NOT NULL OR cost IS NOT NULL OR cached > 0 OR cache_write > 0 OR cache_write_1h > 0 OR reasoning > 0
      GROUP BY day, source, model`).all().map(row => [JSON.stringify([row.day, row.source, row.model]), row]));
    return query.daily(db).map(row => {
      if (row.cost === null || row.partial) throw new Error(`Unpriced usage on ${row.day}`);
      const write = writes.get(JSON.stringify([row.day, row.tool, row.model]));
      if (row.missingInput || row.missingCached || row.missingOutput || !write || write.missing ||
          ![row.input, row.cached, row.output, write.total].every(Number.isFinite)) throw new Error(`Incomplete token counts on ${row.day}`);
      if (write.inconsistent || write.total !== (row.cacheWrite ?? 0) ||
          row.input < 0 || row.cached < 0 || row.output < 0 || row.cached + write.total > row.input) {
        throw new Error(`Inconsistent token counts on ${row.day}`);
      }
      return { day: row.day, inputTokens: row.input - row.cached - write.total, outputTokens: row.output,
        cacheCreationTokens: write.total, cacheReadTokens: row.cached, totalCost: row.cost };
    });
  } finally {
    if (previousZone === undefined) delete process.env.TZ; else process.env.TZ = previousZone;
  }
}

function validateFixture(lines) {
  for (const line of lines) {
    const usage = line.message?.usage;
    if (!['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']
      .every(field => Number.isSafeInteger(usage?.[field]) && usage[field] >= 0)) throw new Error('Incomplete synthetic usage.');
  }
}

async function withFixture(compare) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-parity-')));
  try {
    const folder = path.join(home, '.claude', 'projects', 'fixture');
    fs.mkdirSync(folder, { recursive: true });
    const lines = [
      ['2026-12-01T12:00:00.000Z', 'msg_fixture_1', 1000, 200, 300, 50],
      ['2026-12-02T12:00:00.000Z', 'msg_fixture_2', 500, 100, 400, 70],
    ].map(([timestamp, id, input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens]) => ({
      type: 'assistant', timestamp, sessionId: 'fixture-session', requestId: id,
      message: { id, role: 'assistant', model: 'claude-sonnet-4-20250514', usage: { input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens } },
    }));
    validateFixture(lines);
    fs.writeFileSync(path.join(folder, 'fixture.jsonl'), lines.map(line => JSON.stringify(line)).join('\n') + '\n');
    const ledger = openLedger(path.join(home, 'usage.sqlite'));
    try {
      ledger.setPricer(createPricer());
      await importClaude({ home, env: {}, state: {}, commit: batch => ledger.commitImport(batch) });
    }
    finally { ledger.close(); }
    const db = query.open(home);
    let harbor;
    try { harbor = harborDaily(db); }
    finally { db.close(); }
    return await compare({ home, harbor });
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
}

async function run(binary = selectedBinary(process.argv.slice(2))) {
  const { tool, reason, error } = availability({ binary });
  if (error) throw new Error(reason);
  if (reason) {
    console.log(`Skipped: ${reason}.`);
    return null;
  }
  return withFixture(async ({ home, harbor }) => {
    const isolatedTool = path.join(home, 'ccusage');
    fs.copyFileSync(tool, isolatedTool);
    fs.chmodSync(isolatedTool, 0o700);
    const profile = `(version 1) (deny default) (allow process*) (allow sysctl-read) (allow file-read* (literal "/") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/System") (literal "/private/etc/localtime") (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom") (literal ${JSON.stringify(isolatedTool)}) (subpath ${JSON.stringify(home)})) (allow file-write* (subpath ${JSON.stringify(home)}) (literal "/dev/null")) (deny file-read* (subpath ${JSON.stringify(os.userInfo().homedir)})) (deny network*)`;
    const execute = args => spawnSync('/usr/bin/sandbox-exec', ['-p', profile, isolatedTool, ...args], {
      cwd: home, encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024,
      env: { HOME: home, USERPROFILE: home, TMPDIR: home, XDG_CONFIG_HOME: path.join(home, 'config'), XDG_CACHE_HOME: path.join(home, 'cache'),
        XDG_DATA_HOME: path.join(home, 'data'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex'),
        DO_NOT_TRACK: '1', PATH: '/usr/bin:/bin', TZ: 'UTC', NO_COLOR: '1' },
    });
    const result = pinnedDaily(execute);
    if (result.error || result.status !== 0) throw new Error(`ccusage failed: ${result.error?.message || result.stderr || result.status}`);
    const report = JSON.parse(result.stdout);
    const daily = normalizeDaily(report.daily);
    if (daily.length !== 2 || harbor.length !== 2) throw new Error('Expected two daily reports.');
    const diff = differences(harbor, daily);
    console.log(diff.length ? JSON.stringify(diff, null, 2) : 'Synthetic daily totals match.');
    return diff;
  });
}

if (require.main === module) run().then(diff => { if (diff?.length) process.exitCode = 1; }).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { CCUSAGE_VERSION, availability, selectedBinary, validateVersion, pinnedDaily, differences, normalizeDaily, harborDaily, validateFixture, withFixture, run };
