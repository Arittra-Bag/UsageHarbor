'use strict';

// The import worker runs from app.asar.unpacked, so every file it requires must be unpacked too.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

test('every file the import worker requires outside its folder is unpacked from the asar', () => {
  const yml = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8').replace(/\r\n/g, '\n');
  const unpack = /^asarUnpack:\n((?: {2}- .+\n)+)/m.exec(yml)[1].split('\n').filter(Boolean).map((line) => line.slice(4));
  const covered = (file) => unpack.some((entry) => (entry.endsWith('/**') ? file.startsWith(entry.slice(0, -2)) : file === entry));
  const folder = path.join(root, 'desktop', 'importers');
  for (const name of fs.readdirSync(folder).filter((file) => file.endsWith('.cjs'))) {
    for (const [, target] of fs.readFileSync(path.join(folder, name), 'utf8').matchAll(/require\('(\.\.\/[^']+)'\)/g)) {
      const file = path.relative(root, path.resolve(folder, target)).split(path.sep).join('/');
      assert.ok(covered(file), `${name} requires ${file}, which is not in asarUnpack`);
    }
  }
});

test('the Windows app ID for notifications matches the installer appId', () => {
  const appId = /^appId: (.+)$/m.exec(fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8'))[1].trim();
  const main = fs.readFileSync(path.join(root, 'desktop', 'main.cjs'), 'utf8');
  assert.match(main, new RegExp(`setAppUserModelId\\("${appId.replace(/\./g, '\\.')}"\\)`));
});
