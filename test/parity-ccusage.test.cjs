'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { availability, differences, normalizeDaily, withFixture, run } = require('../scripts/parity-ccusage.cjs');
const { createPricer } = require('../desktop/pricing.cjs');

test('daily differences identify changed and missing totals', () => {
  const harbor = [{ day: '2026-12-01', inputTokens: 10, outputTokens: 5, cacheCreationTokens: 2, cacheReadTokens: 3, totalCost: 1 }];
  const other = [{ date: '2026-12-01', inputTokens: 11, outputTokens: 5, cacheCreationTokens: 2, cacheReadTokens: 3, totalCost: 1 }];
  assert.deepEqual(differences(harbor, other), [{ day: '2026-12-01', field: 'inputTokens', harbor: 10, ccusage: 11 }]);
  assert.equal(differences(harbor, []).length, 5);
  assert.throws(() => differences(harbor, [{ date: '2026-12-01' }]), /Invalid ccusage report/);
  const earlier = { ...harbor[0], day: '2026-11-30' };
  assert.deepEqual([...new Set(differences([harbor[0], earlier], []).map(row => row.day))], ['2026-11-30', '2026-12-01']);
  assert.deepEqual(differences(harbor, [{ ...other[0], inputTokens: 10, totalCost: 1.0000001 }]), []);
  assert.equal(differences(harbor, [{ ...other[0], inputTokens: 10, totalCost: 1.000002 }])[0].field, 'totalCost');
});

test('daily dates accept both report shapes and reject conflicts and duplicates', () => {
  assert.deepEqual(normalizeDaily([{ date: '2026-12-01' }, { period: '2026-12-02' }]).map(row => row.date), ['2026-12-01', '2026-12-02']);
  assert.equal(normalizeDaily([{ date: '2026-12-01', period: '2026-12-01' }])[0].date, '2026-12-01');
  assert.throws(() => normalizeDaily([{ date: '2026-12-01', period: '2026-12-02' }]), /Conflicting/);
  assert.throws(() => normalizeDaily([{ date: '2026-12-01' }, { period: '2026-12-01' }]), /Duplicate/);
  assert.throws(() => normalizeDaily([{ period: '2026-02-30' }]), /Invalid daily date/);
});

test('synthetic report uses bundled prices and removes its temporary home', async () => {
  let home;
  const price = createPricer();
  await withFixture(fixture => {
    home = fixture.home;
    assert.ok(fs.existsSync(home));
    assert.deepEqual(fixture.harbor, [
      { day: '2026-12-01', inputTokens: 1000, outputTokens: 50, cacheCreationTokens: 200, cacheReadTokens: 300,
        totalCost: price({ model: 'claude-sonnet-4-20250514', input: 1500, output: 50, cacheWrite: 200, cached: 300 }).cost },
      { day: '2026-12-02', inputTokens: 500, outputTokens: 70, cacheCreationTokens: 100, cacheReadTokens: 400,
        totalCost: price({ model: 'claude-sonnet-4-20250514', input: 1000, output: 70, cacheWrite: 100, cached: 400 }).cost },
    ]);
    assert.ok(fixture.harbor.every(row => Number.isFinite(row.totalCost) && row.totalCost > 0));
  });
  assert.equal(fs.existsSync(home), false);
  await assert.rejects(withFixture(fixture => { home = fixture.home; throw new Error('fixture failure'); }), /fixture failure/);
  assert.equal(fs.existsSync(home), false);
});

test('availability distinguishes missing tools, platforms and sandbox access', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-parity-path-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tool = path.join(dir, 'ccusage');
  fs.writeFileSync(tool, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const nonExec = path.join(dir, 'plain');
  fs.writeFileSync(nonExec, '#!/bin/sh\nexit 0\n', { mode: 0o644 });
  const options = { binary: tool, platform: 'darwin', sandbox: process.execPath };
  assert.deepEqual(availability({ ...options, binary: '' }), { reason: 'ccusage was not specified with --ccusage or CCUSAGE_BIN' });
  assert.match(availability({ ...options, platform: 'linux' }).reason, /only supported on macOS/);
  assert.match(availability({ ...options, sandbox: path.join(dir, 'missing') }).reason, /sandbox-exec is unavailable/);
  const missing = availability({ ...options, binary: path.join(dir, 'nope') });
  assert.equal(missing.error, true);
  assert.match(missing.reason, /does not exist/);
  const missingLinux = availability({ ...options, binary: path.join(dir, 'nope'), platform: 'linux' });
  assert.equal(missingLinux.error, true);
  assert.match(missingLinux.reason, /does not exist/);
  const notFile = availability({ ...options, binary: dir });
  assert.equal(notFile.error, true);
  assert.match(notFile.reason, /not a file/);
  if (process.platform !== 'win32') {
    const noExec = availability({ ...options, binary: nonExec });
    assert.equal(noExec.error, true);
    assert.match(noExec.reason, /not executable/);
  }
  assert.equal(availability(options).tool, fs.realpathSync(tool));
});

test('parity script exits 0 when no binary is named and 1 when a named binary is invalid', t => {
  const { spawnSync } = require('node:child_process');
  const script = path.join(__dirname, '..', 'scripts', 'parity-ccusage.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-parity-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const nonExec = path.join(dir, 'plain');
  fs.writeFileSync(nonExec, '#!/bin/sh\nexit 0\n', { mode: 0o644 });

  const env = { ...process.env };
  delete env.CCUSAGE_BIN;
  const skipped = spawnSync(process.execPath, [script], { encoding: 'utf8', env });
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /^Skipped:/);

  const cases = [
    [['--ccusage', path.join(dir, 'missing')], {}, /does not exist/],
    [[], { CCUSAGE_BIN: dir }, /not a file/],
  ];
  if (process.platform !== 'win32') cases.push([['--ccusage', nonExec], {}, /not executable/]);
  for (const [args, extraEnv, pattern] of cases) {
    const res = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...env, ...extraEnv } });
    assert.equal(res.status, 1);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, pattern);
  }
});

test('synthetic daily totals match the installed tool offline', { skip: availability({ binary: process.env.CCUSAGE_BIN }).reason || false }, async () => {
  assert.deepEqual(await run(process.env.CCUSAGE_BIN), []);
});
