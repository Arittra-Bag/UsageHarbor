"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const root = join(__dirname, "..");

test("CLI package excludes Node releases that require the SQLite flag", () => {
  const pkg = JSON.parse(readFileSync(join(root, "packaging/npm/package.json")));
  assert.equal(pkg.engines.node, "^22.13.0 || >=23.4.0");
});

test("Scoop removes the setup executable during uninstall", () => {
  const manifest = JSON.parse(readFileSync(join(root, "packaging/scoop/usage-harbor.json")));
  assert.equal(manifest.uninstaller.script, 'Remove-Item -LiteralPath "$dir\\setup.exe" -Force');
});
