'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { availability, CCUSAGE_VERSION } = require('../scripts/parity-ccusage.cjs');

test('accepts only pinned native binaries inside the configured npm cache', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-cache-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cache = path.join(fs.realpathSync(home), '.npm');
  const pkg = path.join(cache, '_npx/abcdef/node_modules/@ccusage', `ccusage-darwin-${process.arch}`);
  const bin = path.join(pkg, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'ccusage'), 'synthetic', { mode: 0o755 });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: `@ccusage/ccusage-darwin-${process.arch}`, version: '20.1.2' }));
  const options = { pathValue: bin, platform: 'darwin', sandbox: process.execPath, npmCache: cache };
  assert.equal(availability(options).tool, path.join(bin, 'ccusage'));
  assert.equal(CCUSAGE_VERSION, '20.1.2');
  assert.ok(availability({ ...options, npmCache: cache + '-other' }).reason);
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'wrong', version: CCUSAGE_VERSION }));
  assert.ok(availability(options).reason);
});
