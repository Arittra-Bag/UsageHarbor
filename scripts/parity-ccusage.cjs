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

function cachedModules(modules, cache) {
  try {
    const root = fs.realpathSync(cache);
    const relative = path.relative(root, modules);
    return /^_npx\/[a-f0-9]+\/node_modules$/.test(relative) && fs.realpathSync(modules) === modules;
  } catch { return false; }
}

function pinnedTemporaryNative(file, cache) {
  const match = file.match(/^(.*\/node_modules)\/@ccusage\/(ccusage-darwin-(?:arm64|x64))\/bin\/ccusage$/);
  if (!match || !(cachedModules(match[1], cache) || /^\/private\/tmp\/[^/]+\/cache\/npm\/_npx\/[a-f0-9]+\/node_modules$/.test(match[1]))) return false;
  if (cache && cachedModules(match[1], cache)) return pinnedManifest(path.dirname(path.dirname(file)), `@ccusage/${match[2]}`);
  const manifest = path.join(path.dirname(path.dirname(file)), 'package.json');
  try {
    if (fs.realpathSync(manifest) !== manifest) return false;
    return JSON.parse(fs.readFileSync(manifest, 'utf8')).version === CCUSAGE_VERSION;
  } catch { return false; }
}

function pinnedManifest(folder, name) {
  const manifest = path.join(folder, 'package.json');
  try {
    if (fs.realpathSync(manifest) !== manifest) return false;
    const data = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    return data.name === name && data.version === CCUSAGE_VERSION;
  } catch { return false; }
}

function resolveNpmNative(file, cache) {
  const suffix = '/node_modules/ccusage/src/cli.js';
  if (!file.endsWith(suffix)) return undefined;
  const modules = file.slice(0, -'/ccusage/src/cli.js'.length);
  const temporary = /^\/private\/tmp\/[^/]+\/cache\/npm\/_npx\/[a-f0-9]+\/node_modules$/.test(modules);
  if (!['/usr/', '/opt/'].some(root => file.startsWith(root)) && !temporary && !cachedModules(modules, cache)) return null;
  const name = `@ccusage/ccusage-darwin-${process.arch}`;
  const native = path.join(modules, name);
  const binary = path.join(native, 'bin', 'ccusage');
  try {
    if (!pinnedManifest(path.join(modules, 'ccusage'), 'ccusage') || !pinnedManifest(native, name) || fs.realpathSync(binary) !== binary) return null;
    fs.accessSync(binary, fs.constants.X_OK);
    return binary;
  } catch { return null; }
}

function validateVersion(result) {
  if (result.error || result.status !== 0) throw new Error('Could not verify ccusage version in the offline sandbox.');
  if (result.stdout.trim() !== `ccusage ${CCUSAGE_VERSION}`) throw new Error(`Expected ccusage version ${CCUSAGE_VERSION}.`);
}

function pinnedDaily(execute) {
  validateVersion(execute(['--version']));
  return execute(['daily', '--json', '--offline', '--timezone', 'UTC']);
}

function discoverNpmCache({ pathValue = process.env.PATH || '', callerHome = os.userInfo().homedir, cwd = process.cwd(), configEnv = process.env, sandbox = '/usr/bin/sandbox-exec' } = {}) {
  let npm;
  for (const dir of pathValue.split(path.delimiter).filter(Boolean)) {
    try { npm = fs.realpathSync(path.resolve(dir, 'npm')); fs.accessSync(npm, fs.constants.X_OK); break; }
    catch { npm = null; }
  }
  if (!npm) return '';
  const configs = [path.join(callerHome, '.npmrc')];
  const directories = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    directories.push(dir);
    configs.push(path.join(dir, '.npmrc'), path.join(dir, 'package.json'));
    if (dir === path.dirname(dir)) break;
  }
  const env = { HOME: callerHome, USERPROFILE: callerHome, PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin', npm_config_update_notifier: 'false', npm_config_loglevel: 'silent' };
  for (const key of ['npm_config_cache', 'NPM_CONFIG_CACHE', 'npm_config_userconfig', 'NPM_CONFIG_USERCONFIG', 'npm_config_globalconfig', 'NPM_CONFIG_GLOBALCONFIG']) {
    if (configEnv[key]) {
      env[key] = configEnv[key];
      if (/config$/i.test(key)) configs.push(path.resolve(cwd, configEnv[key]));
    }
  }
  const allowedConfigs = configs.map(file => {
    try { return fs.realpathSync(file); } catch { return file; }
  }).map(file => `(literal ${JSON.stringify(file)})`).join(' ');
  const allowedDirectories = directories.map(dir => `(literal ${JSON.stringify(dir)})`).join(' ');
  const profile = `(version 1) (deny default) (allow process*) (allow sysctl-read) (allow file-read* (literal "/") (subpath "/usr") (subpath "/opt") (subpath "/bin") (subpath "/System") (literal "/private/etc/localtime") (literal "/dev/null") (literal ${JSON.stringify(npm)}) ${allowedConfigs}) (allow file-read* ${allowedDirectories}) (allow file-write* (literal "/dev/null")) (deny network*)`;
  const result = spawnSync(sandbox, ['-p', profile, npm, 'config', 'get', 'cache'], { cwd, env, encoding: 'utf8', timeout: 5000, maxBuffer: 8192 });
  return result.status === 0 && path.isAbsolute(result.stdout.trim()) ? result.stdout.trim() : '';
}

function availability({ pathValue = process.env.PATH || '', platform = process.platform, sandbox = '/usr/bin/sandbox-exec', npmCache } = {}) {
  let tool = null;
  for (const dir of pathValue.split(path.delimiter).filter(Boolean)) {
    try {
      const file = fs.realpathSync(path.resolve(dir, 'ccusage'));
      fs.accessSync(file, fs.constants.X_OK);
      tool = file;
      break;
    } catch { /* Try the next PATH entry. */ }
  }
  if (!tool) return { reason: 'ccusage was not found on PATH' };
  if (platform !== 'darwin') return { reason: 'offline isolation is only supported on macOS' };
  try { fs.accessSync(sandbox, fs.constants.X_OK); }
  catch { return { reason: 'macOS sandbox-exec is unavailable' }; }
  if (npmCache === undefined) {
    npmCache = discoverNpmCache({ pathValue, sandbox });
  }
  const native = resolveNpmNative(tool, npmCache);
  if (native === null) return { reason: 'ccusage npm launcher has no matching pinned native executable' };
  if (native) tool = native;
  if (!['/usr/', '/opt/'].some(root => tool.startsWith(root)) && !pinnedTemporaryNative(tool, npmCache)) {
    return { reason: 'ccusage is outside supported system paths and cannot be isolated from the real home' };
  }
  return { tool };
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

async function run() {
  const { tool, reason } = availability();
  if (reason) {
    console.log(`Skipped: ${reason}.`);
    return null;
  }
  return withFixture(async ({ home, harbor }) => {
    let isolatedTool = tool;
    if (tool.startsWith(`${os.userInfo().homedir}/`)) {
      isolatedTool = path.join(home, 'ccusage');
      fs.copyFileSync(tool, isolatedTool);
      fs.chmodSync(isolatedTool, 0o700);
    }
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
module.exports = { CCUSAGE_VERSION, discoverNpmCache, availability, validateVersion, pinnedDaily, differences, normalizeDaily, harborDaily, validateFixture, withFixture, run };
