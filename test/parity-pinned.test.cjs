'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { availability, CCUSAGE_VERSION } = require('../scripts/parity-ccusage.cjs');

test('isolated pinned native executable is discovered without accepting other versions', { skip: process.platform !== 'darwin' }, t => {
  const root = fs.mkdtempSync('/private/tmp/harbor-pinned-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pkg = path.join(root, 'cache/npm/_npx/abcdef/node_modules/@ccusage/ccusage-darwin-arm64');
  const bin = path.join(pkg, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'ccusage'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version: CCUSAGE_VERSION }));
  const options = { pathValue: bin, platform: 'darwin', sandbox: process.execPath };
  assert.equal(availability(options).tool, path.join(bin, 'ccusage'));
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version: '20.1.1' }));
  assert.match(availability(options).reason, /outside supported/);
});
