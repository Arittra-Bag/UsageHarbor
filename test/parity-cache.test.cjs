'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { selectedBinary } = require('../scripts/parity-ccusage.cjs');

test('explicit argument takes precedence over the environment', () => {
  assert.equal(selectedBinary(['--ccusage', '/fixture/cli'], { CCUSAGE_BIN: '/fixture/env' }), '/fixture/cli');
  assert.equal(selectedBinary([], { CCUSAGE_BIN: '/fixture/env' }), '/fixture/env');
  assert.equal(selectedBinary([], {}), undefined);
  assert.equal(selectedBinary(['--ccusage', './-fixture'], {}), './-fixture');
});

test('invalid arguments fail instead of discovering an executable', () => {
  for (const args of [['--ccusage'], ['--ccusage', '--bogus'], ['--other', '/fixture'], ['--ccusage', '/fixture', 'extra']]) {
    assert.throws(() => selectedBinary(args, { CCUSAGE_BIN: '/fixture/env' }), /Usage:/);
  }
});
