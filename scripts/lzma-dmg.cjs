// electron-builder 26.18 refuses the lzma (ULMO) dmg format, so each macOS image is converted after the build.
const { execFileSync } = require('node:child_process');
const { renameSync, rmSync } = require('node:fs');

module.exports = ({ artifactPaths }) => {
  if (process.platform !== 'darwin') return [];
  for (const dmg of artifactPaths.filter(file => file.endsWith('.dmg'))) {
    const temp = dmg.slice(0, -4) + '.lzma.dmg';
    rmSync(temp, { force: true });
    execFileSync('/usr/bin/hdiutil', ['convert', dmg, '-format', 'ULMO', '-o', temp, '-quiet']);
    renameSync(temp, dmg);
  }
  return [];
};
