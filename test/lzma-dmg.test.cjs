const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const lzmaDmg = require('../scripts/lzma-dmg.cjs');

test('converts a dmg to lzma in place and leaves other artifacts alone', { skip: process.platform !== 'darwin' }, t => {
  const folder = mkdtempSync(path.join(tmpdir(), 'lzma-dmg-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const dmg = path.join(folder, 'Sample.dmg');
  execFileSync('/usr/bin/hdiutil', ['create', '-size', '1m', '-fs', 'HFS+', '-volname', 'Sample', '-quiet', dmg]);
  assert.deepEqual(lzmaDmg({ artifactPaths: [dmg, path.join(folder, 'Sample.exe')] }), []);
  assert.match(execFileSync('/usr/bin/hdiutil', ['imageinfo', dmg], { encoding: 'utf8' }), /Format: ULMO/);
});
