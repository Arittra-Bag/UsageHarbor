'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { availability, differences, run } = require('../scripts/parity-ccusage.cjs');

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

test('availability distinguishes missing tools, platforms and sandbox access', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-parity-path-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const options = { pathValue: dir, platform: 'darwin', sandbox: process.execPath };
  assert.match(availability(options).reason, /not found on PATH/);
  const tool = path.join(dir, 'ccusage');
  fs.writeFileSync(tool, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  assert.match(availability({ ...options, platform: 'linux' }).reason, /only supported on macOS/);
  assert.match(availability({ ...options, sandbox: path.join(dir, 'missing') }).reason, /sandbox-exec is unavailable/);
  assert.match(availability(options).reason, /outside supported system paths/);
});

test('synthetic daily totals match the installed tool offline', { skip: availability().reason || false }, async () => {
  assert.deepEqual(await run(), []);
});
