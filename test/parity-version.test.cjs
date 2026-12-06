'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateVersion, pinnedDaily, CCUSAGE_VERSION } = require('../scripts/parity-ccusage.cjs');

test('only the exact approved executable version is accepted', () => {
  assert.doesNotThrow(() => validateVersion({ status: 0, stdout: `ccusage ${CCUSAGE_VERSION}\n` }));
  assert.throws(() => validateVersion({ status: 0, stdout: 'ccusage 20.1.1\n' }), new RegExp(CCUSAGE_VERSION.replaceAll('.', '\\.')));
  assert.throws(() => validateVersion({ status: 1, stdout: `ccusage ${CCUSAGE_VERSION}\n` }), /version/);
});

test('wrong executable versions stop before the daily command', () => {
  const calls = [];
  const execute = args => { calls.push(args); return { status: 0, stdout: 'ccusage 20.1.1\n' }; };
  assert.throws(() => pinnedDaily(execute), new RegExp(CCUSAGE_VERSION.replaceAll('.', '\\.')));
  assert.deepEqual(calls, [['--version']]);
});
