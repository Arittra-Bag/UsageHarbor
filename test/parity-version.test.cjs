'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { availability, validateVersion, pinnedDaily, CCUSAGE_VERSION } = require('../scripts/parity-ccusage.cjs');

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

test('pinned temporary npm launcher resolves only its pinned native sibling', { skip: process.platform !== 'darwin' }, t => {
  const root = fs.mkdtempSync('/private/tmp/harbor-wrapper-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const modules = path.join(root, 'cache/npm/_npx/abcdef/node_modules');
  const wrapper = path.join(modules, 'ccusage');
  const native = path.join(modules, '@ccusage', `ccusage-darwin-${process.arch}`);
  fs.mkdirSync(path.join(wrapper, 'src'), { recursive: true });
  fs.mkdirSync(path.join(native, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(modules, '.bin'));
  fs.writeFileSync(path.join(wrapper, 'src/cli.js'), 'synthetic', { mode: 0o755 });
  fs.writeFileSync(path.join(wrapper, 'package.json'), JSON.stringify({ name: 'ccusage', version: CCUSAGE_VERSION }));
  fs.writeFileSync(path.join(native, 'bin/ccusage'), 'synthetic', { mode: 0o755 });
  fs.writeFileSync(path.join(native, 'package.json'), JSON.stringify({ name: `@ccusage/ccusage-darwin-${process.arch}`, version: CCUSAGE_VERSION }));
  fs.symlinkSync('../ccusage/src/cli.js', path.join(modules, '.bin/ccusage'));
  const options = { pathValue: path.join(modules, '.bin'), platform: 'darwin', sandbox: process.execPath };
  assert.equal(availability(options).tool, path.join(native, 'bin/ccusage'));
  fs.writeFileSync(path.join(native, 'package.json'), JSON.stringify({ name: `@ccusage/ccusage-darwin-${process.arch}`, version: '20.1.1' }));
  assert.match(availability(options).reason, /pinned native/);
});
