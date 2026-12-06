'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pinnedDaily, CCUSAGE_VERSION } = require('../scripts/parity-ccusage.cjs');

test('the daily command runs only after the pinned version is verified', () => {
  const calls = [];
  const result = pinnedDaily(args => {
    calls.push(args);
    return { status: 0, stdout: `ccusage ${CCUSAGE_VERSION}\n` };
  });
  assert.equal(result.status, 0);
  assert.deepEqual(calls, [['--version'], ['daily', '--json', '--offline', '--timezone', 'UTC']]);
});
