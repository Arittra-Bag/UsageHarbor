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

test('cache discovery confines an untrusted npm executable', { skip: process.platform !== 'darwin' }, t => {
  const { discoverNpmCache } = require('../scripts/parity-ccusage.cjs');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-discovery-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const callerHome = path.join(root, 'caller');
  fs.mkdirSync(callerHome);
  const npm = path.join(root, 'npm');
  fs.writeFileSync(path.join(callerHome, '.npmrc'), `${root}/cache\n`);
  fs.writeFileSync(npm, `#!/bin/sh\necho leak > '${callerHome}/leak' 2>/dev/null\ncat "$HOME/.npmrc"\n`, { mode: 0o755 });
  assert.equal(discoverNpmCache({ pathValue: root, callerHome }), path.join(root, 'cache'));
  assert.equal(fs.existsSync(path.join(callerHome, 'leak')), false);
});

test('discovers cache from synthetic project and selected user configuration', { skip: process.platform !== 'darwin' }, t => {
  const { discoverNpmCache } = require('../scripts/parity-ccusage.cjs');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-config-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const callerHome = path.join(root, 'home');
  const cwd = path.join(root, 'project');
  fs.mkdirSync(callerHome);
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'package.json'), '{}');
  fs.writeFileSync(path.join(cwd, '.npmrc'), `cache=${root}/project-cache\n`);
  assert.equal(discoverNpmCache({ callerHome, cwd, configEnv: {} }), `${root}/project-cache`);
  fs.unlinkSync(path.join(cwd, '.npmrc'));
  const userconfig = path.join(root, 'custom.npmrc');
  fs.writeFileSync(userconfig, `cache=${root}/custom-cache\n`);
  assert.equal(discoverNpmCache({ callerHome, cwd, configEnv: { npm_config_userconfig: userconfig } }), `${root}/custom-cache`);
});
