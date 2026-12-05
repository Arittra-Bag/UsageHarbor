'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { executable, differences, run } = require('../scripts/parity-ccusage.cjs');

test('daily differences identify changed and missing totals', () => {
  const harbor = [{ day: '2026-12-01', inputTokens: 10, outputTokens: 5, cacheCreationTokens: 2, cacheReadTokens: 3, totalCost: 1 }];
  const other = [{ date: '2026-12-01', inputTokens: 11, outputTokens: 5, cacheCreationTokens: 2, cacheReadTokens: 3, totalCost: 1 }];
  assert.deepEqual(differences(harbor, other), [{ day: '2026-12-01', field: 'inputTokens', harbor: 10, ccusage: 11 }]);
  assert.equal(differences(harbor, []).length, 5);
  assert.throws(() => differences(harbor, [{ date: '2026-12-01' }]), /Invalid ccusage report/);
});

test('synthetic daily totals match the installed tool offline', { skip: !executable() || process.platform !== 'darwin' ? 'ccusage on a system PATH and macOS sandbox-exec are required' : false }, async () => {
  assert.deepEqual(await run(), []);
});
