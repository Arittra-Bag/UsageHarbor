const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const sh = path.join(__dirname, '..', 'site', 'install.sh');
const ps1 = path.join(__dirname, '..', 'site', 'install.ps1');
const url = file => `https://github.com/Arittra-Bag/UsageHarbor/releases/download/v9.8.7/UsageHarbor-9.8.7-${file}`;
// Every run is a dry run with a fixed version, so no test touches the network or installs anything.
const run = (command, args, env) => spawnSync(command, args, { encoding: 'utf8', env: { ...process.env, UH_DRY_RUN: '1', UH_VERSION: '9.8.7', ...env } });
// Git for Windows checks install.sh out with CRLF line endings, which sh cannot read.
const noSh = process.platform === 'win32' && 'install.sh is for macOS and Linux';
const powershell = ['pwsh', 'powershell'].find(name => spawnSync(name, ['-NoProfile', '-Command', 'exit 0']).status === 0);

test('install.sh passes the shell syntax check', { skip: noSh }, () => {
  const result = spawnSync('sh', ['-n', sh], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('install.sh dry run prints the exact asset URL for each system', { skip: noSh }, () => {
  const cases = [
    ['Darwin', 'arm64', 'macOS-arm64.dmg'],
    ['Darwin', 'x86_64', 'macOS-x64.dmg'],
    ['Linux', 'x86_64', 'Ubuntu-amd64.deb'],
    ['Linux', 'aarch64', 'Ubuntu-arm64.deb'],
  ];
  for (const [os, arch, file] of cases) {
    const result = run('sh', [sh], { UH_OS: os, UH_ARCH: arch });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), url(file), `${os} ${arch}`);
  }
  assert.equal(run('sh', [sh], { UH_OS: 'Darwin', UH_ARCH: 'arm64', UH_VERSION: 'v9.8.7' }).stdout.trim(), url('macOS-arm64.dmg'));
});

test('install.sh stops on a system it has no installer for', { skip: noSh }, () => {
  for (const env of [{ UH_OS: 'Plan9', UH_ARCH: 'x86_64' }, { UH_OS: 'Linux', UH_ARCH: 'riscv64' }]) {
    const result = run('sh', [sh], env);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^Error: There is no Usage Harbor/);
  }
});

test('install.ps1 dry run prints the exact asset URL for x64 and Arm64', { skip: powershell ? false : 'pwsh or powershell is not on PATH' }, () => {
  for (const [arch, file] of [['x64', 'Windows-x64.exe'], ['arm64', 'Windows-arm64.exe']]) {
    const result = run(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { UH_ARCH: arch });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), url(file), arch);
  }
});

test('install.ps1 opens the app from the folder the per-user installer uses', () => {
  // electron-builder names a one-click per-user install folder after the package name and the program after the product name.
  const { name, productName } = require('../package.json');
  assert.ok(fs.readFileSync(ps1, 'utf8').includes(`Join-Path $env:LOCALAPPDATA 'Programs\\${name}\\${productName}.exe'`));
});
