const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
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

// The tests below go past the dry run, inside a sandbox. PATH holds one folder: fake commands, plus links to the few real
// tools the script needs. So the real curl, sudo, open and osascript cannot run, and the install folder is a temp folder.
const real = tool => ['/usr/bin', '/bin', '/sbin'].map(dir => path.join(dir, tool)).find(file => fs.existsSync(file));
const noShasum = noSh || (!real('shasum') && 'shasum was not found');
const asset = 'UsageHarbor-9.8.7-macOS-arm64.dmg';
const sum = createHash('sha256').update('payload').digest('hex');
// The fake curl serves the release folder by file name, to the -o file or to stdout, and logs its arguments beside that folder.
const curl = 'printf "%s\\n" "$*" >> "${RELEASE%/*}/curl.log"\nwhile [ $# -gt 1 ]; do [ "$1" != -o ] || out="$2"; shift; done\n[ -n "${out:-}" ] || exec cat "$RELEASE/${1##*/}"\ncp "$RELEASE/${1##*/}" "$out"';
// macOS mktemp ignores TMPDIR, so the fake sends the script's temp folder into the sandbox. Other calls go through as they are.
const mktemp = `[ $# -gt 1 ] || set -- -d "$TMPDIR/tmp.XXXXXX"\nexec ${real('mktemp')} "$@"`;
// The fake disk image holds a bundle marked new, and the fake open records what it was asked to open.
const mac = {
  hdiutil: '[ "$1" = attach ] || exit 0\nwhile [ "$1" != -mountpoint ]; do shift; done\nmkdir "$2/Usage Harbor.app" && echo new > "$2/Usage Harbor.app/version"',
  ditto: 'cp -R "$1" "$2"', pgrep: 'exit 1', osascript: 'exit 0', open: 'echo "$1" > "$HOME/opened"',
};

function sandbox(t, sums, fakes = {}) {
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor install-'));
  t.after(() => fs.rmSync(box, { recursive: true, force: true }));
  for (const dir of ['bin', 'release', 'tmp', 'home', 'Apps']) fs.mkdirSync(path.join(box, dir));
  // The fakes are written before the links, and never through one, so no real tool can be overwritten.
  for (const [name, body] of Object.entries({ curl, mktemp, ...fakes })) fs.writeFileSync(path.join(box, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755, flag: 'wx' });
  for (const tool of ['awk', 'cat', 'chmod', 'cp', 'head', 'mkdir', 'mktemp', 'mv', 'rm', 'rmdir', 'sed', 'sha256sum', 'shasum']) {
    if (real(tool) && !fs.existsSync(path.join(box, 'bin', tool))) fs.symlinkSync(real(tool), path.join(box, 'bin', tool));
  }
  fs.writeFileSync(path.join(box, 'release', asset), 'payload');
  fs.writeFileSync(path.join(box, 'release', 'SHA256SUMS.txt'), sums);
  return box;
}

function install(box, env) {
  // Without this line the script would install to /Applications, so nothing is run unless it is there.
  assert.ok(fs.readFileSync(sh, 'utf8').includes('dest="${UH_TEST_DEST:-/Applications}"'));
  return spawnSync('/bin/sh', [sh], { encoding: 'utf8', timeout: 30000, env: { PATH: path.join(box, 'bin'), HOME: path.join(box, 'home'),
    TMPDIR: path.join(box, 'tmp'), RELEASE: path.join(box, 'release'), UH_TEST_DEST: path.join(box, 'Apps'), UH_VERSION: '9.8.7', UH_OS: 'Darwin', UH_ARCH: 'arm64', ...env } });
}

const list = (box, dir) => fs.readdirSync(path.join(box, dir));
const version = app => fs.readFileSync(path.join(app, 'version'), 'utf8').trim();
function oldApp(box, dir = 'Apps') {
  const app = path.join(box, dir, 'Usage Harbor.app');
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, 'version'), 'old\n');
  return app;
}

test('install.sh stops before any install step when the checksum is wrong', { skip: noShasum }, t => {
  const box = sandbox(t, `${'0'.repeat(64)}  ${asset}\n`);
  const result = install(box);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, new RegExp(`^Error: The checksum of ${asset} does not match SHA256SUMS\\.txt\\. Nothing was installed\\.$`, 'm'));
  assert.deepEqual([list(box, 'Apps'), list(box, 'tmp')], [[], []]);
});

test('install.sh stops before any install step when the asset is not in the checksum file', { skip: noSh }, t => {
  const box = sandbox(t, `${sum}  UsageHarbor-9.8.7-Ubuntu-amd64.deb\n`);
  const result = install(box);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, new RegExp(`^Error: ${asset} is not listed in SHA256SUMS\\.txt\\. Nothing was installed\\.$`, 'm'));
  assert.deepEqual([list(box, 'Apps'), list(box, 'tmp')], [[], []]);
});

test('install.sh replaces the old Mac app with the new one and leaves nothing else behind', { skip: noShasum }, t => {
  const box = sandbox(t, `${sum}  ${asset}\n`, mac);
  const app = oldApp(box);
  const result = install(box);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(version(app), 'new');
  assert.deepEqual([list(box, 'Apps'), list(box, 'tmp'), list(box, 'home')], [['Usage Harbor.app'], [], ['opened']]);
  assert.equal(fs.readFileSync(path.join(box, 'home', 'opened'), 'utf8').trim(), app);
});

test('install.sh warns and still opens the new Mac app when the old copy cannot be fully deleted', { skip: noShasum }, t => {
  const box = sandbox(t, `${sum}  ${asset}\n`, mac);
  const app = oldApp(box);
  // A folder with no write permission keeps its file, so rm cannot delete it.
  fs.mkdirSync(path.join(app, 'locked'));
  fs.writeFileSync(path.join(app, 'locked', 'file'), 'x');
  fs.chmodSync(path.join(app, 'locked'), 0o555);
  try {
    const result = install(box);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(version(app), 'new');
    assert.match(result.stdout, /^Usage Harbor is installed, but the old copy in .*\/\.usage-harbor-install\.[^/]+\/old could not be removed\.$/m);
    assert.equal(fs.readFileSync(path.join(box, 'home', 'opened'), 'utf8').trim(), app);
  } finally {
    // Gives write permission back so the sandbox can be removed.
    spawnSync('chmod', ['-R', 'u+w', box]);
  }
});

test('install.sh puts the old Mac app back when the new one cannot be moved into place', { skip: noShasum }, t => {
  // Only the move of the new copy into place fails. The moves of the old app aside and back are real.
  const mv = `case "$1" in */.usage-harbor-install.*/old/*) ;; */.usage-harbor-install.*) echo "mv: made to fail" >&2; exit 1 ;; esac\nexec ${real('mv')} "$@"`;
  const box = sandbox(t, `${sum}  ${asset}\n`, { ...mac, mv });
  const app = oldApp(box);
  const result = install(box);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /mv: made to fail/);
  assert.equal(version(app), 'old');
  assert.deepEqual([list(box, 'Apps'), list(box, 'tmp'), list(box, 'home')], [['Usage Harbor.app'], [], []]);
});

test('install.sh keeps the checked package and names the command to run when Linux has no sudo', { skip: noSh || (!real('sha256sum') && 'sha256sum was not found') }, t => {
  const deb = 'UsageHarbor-9.8.7-Ubuntu-arm64.deb';
  // The fake id answers as a normal user and PATH has no sudo. A call to apt-get would leave a mark in the home folder.
  const box = sandbox(t, `${sum}  ${deb}\n`, { id: 'echo 1000', 'apt-get': 'echo ran > "$HOME/apt-get"' });
  fs.writeFileSync(path.join(box, 'release', deb), 'payload');
  const result = install(box, { UH_OS: 'Linux' });
  assert.equal(result.status, 1, result.stderr);
  const kept = path.join(box, 'tmp', list(box, 'tmp')[0], deb);
  assert.equal(result.stderr.trim(), `Error: sudo was not found, so nothing was installed. As root run: apt-get install "${kept}"`);
  assert.equal(fs.readFileSync(kept, 'utf8'), 'payload');
  assert.deepEqual(list(box, 'home'), []);
});

test('install.sh updates a Mac app that lives only in ~/Applications there, so no second copy appears', { skip: noShasum }, t => {
  const box = sandbox(t, `${sum}  ${asset}\n`, mac);
  const app = oldApp(box, path.join('home', 'Applications'));
  const result = install(box);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(version(app), 'new');
  assert.deepEqual([list(box, 'Apps'), list(box, path.join('home', 'Applications'))], [[], ['Usage Harbor.app']]);
});

test('install.sh makes every curl call HTTPS only, the release lookup included', { skip: noShasum }, t => {
  const box = sandbox(t, `${sum}  ${asset}\n`, mac);
  fs.writeFileSync(path.join(box, 'release', 'latest'), '{"tag_name": "v9.8.7"}\n');
  // With no version given the script looks the release up, so all three of its curl calls run.
  const result = install(box, { UH_VERSION: '' });
  assert.equal(result.status, 0, result.stderr);
  const calls = fs.readFileSync(path.join(box, 'curl.log'), 'utf8').trim().split('\n');
  assert.equal(calls.length, 3, calls.join('\n'));
  for (const call of calls) assert.match(call, /^--proto =https --tlsv1\.2 -f/);
  // A curl call added later has to be covered here too.
  assert.equal(fs.readFileSync(sh, 'utf8').split('\n').filter(line => /^[^#]*\bcurl -/.test(line)).length, 3);
});
