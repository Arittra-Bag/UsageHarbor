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

test("CLI package prepares and includes the money formatter module", () => {
  const { mkdtempSync, mkdirSync, cpSync, writeFileSync, rmSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { spawnSync } = require("node:child_process");
  const dir = mkdtempSync(join(tmpdir(), "harbor-package-"));
  try {
    for (const folder of ["packaging/npm", "cli", "desktop"]) mkdirSync(join(dir, folder), { recursive: true });
    for (const file of ["packaging/npm/prepare.cjs", "packaging/npm/package.json"]) cpSync(join(root, file), join(dir, file));
    for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md", "cli/usage-harbor.cjs", "desktop/query.cjs", "desktop/ledger.cjs", "desktop/sources.cjs", "desktop/export.cjs", "desktop/money.cjs"]) writeFileSync(join(dir, file), `fixture ${file}`);
    const result = spawnSync(process.execPath, [join(dir, "packaging/npm/prepare.cjs")], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(dir, "packaging/npm/desktop/export.cjs"), "utf8"), "fixture desktop/export.cjs");
    const files = JSON.parse(readFileSync(join(dir, "packaging/npm/package.json"))).files;
    assert.ok(files.includes("desktop/export.cjs"));
    assert.equal(readFileSync(join(dir, "packaging/npm/desktop/money.cjs"), "utf8"), "fixture desktop/money.cjs");
    assert.ok(files.includes("desktop/money.cjs"));
    for (const [file, path] of [["cli/usage-harbor.cjs", "../desktop/money.cjs"], ["desktop/export.cjs", "./money.cjs"]]) {
      writeFileSync(join(dir, file), `require("${path}");`);
      const present = spawnSync(process.execPath, [join(dir, "packaging/npm/prepare.cjs")], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir } });
      assert.equal(present.status, 0, present.stderr);
      rmSync(join(dir, "desktop/money.cjs"));
      const missing = spawnSync(process.execPath, [join(dir, "packaging/npm/prepare.cjs")], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir } });
      assert.notEqual(missing.status, 0);
      assert.match(missing.stderr, /money\.cjs/);
      writeFileSync(join(dir, "desktop/money.cjs"), "fixture desktop/money.cjs");
      writeFileSync(join(dir, file), `fixture ${file}`);
    }
    rmSync(join(dir, "desktop/money.cjs"));
    const withoutMoney = spawnSync(process.execPath, [join(dir, "packaging/npm/prepare.cjs")], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir } });
    assert.equal(withoutMoney.status, 0, withoutMoney.stderr);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("combined CLI package includes its transitive runtime files", () => {
  const { mkdtempSync, mkdirSync, cpSync, writeFileSync, rmSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { spawnSync } = require("node:child_process");
  const dir = mkdtempSync(join(tmpdir(), "harbor-combined-package-"));
  try {
    for (const folder of ["packaging/npm", "cli", "desktop"]) mkdirSync(join(dir, folder), { recursive: true });
    for (const file of ["packaging/npm/prepare.cjs", "packaging/npm/package.json"]) cpSync(join(root, file), join(dir, file));
    const source = {
      "LICENSE": "fixture",
      "THIRD_PARTY_NOTICES.md": readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8"),
      "cli/usage-harbor.cjs": 'if (process.argv[2] === "limits") require("../desktop/ledger.cjs"); else require("./mcp.cjs");',
      "cli/mcp.cjs": 'require("../desktop/prices.json");',
      "desktop/ledger.cjs": 'require("./provider-usage.cjs"); require("./plan-window-details.cjs");',
      "desktop/plan-window-details.cjs": "",
      "desktop/provider-usage.cjs": 'require("./sources.cjs");',
      "desktop/prices.json": '{"models":{}}',
      "desktop/query.cjs": "", "desktop/export.cjs": "", "desktop/sources.cjs": "",
    };
    for (const [file, content] of Object.entries(source)) writeFileSync(join(dir, file), content);
    const env = { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir };
    const prepare = spawnSync(process.execPath, [join(dir, "packaging/npm/prepare.cjs")], { encoding: "utf8", env });
    assert.equal(prepare.status, 0, prepare.stderr);
    const files = JSON.parse(readFileSync(join(dir, "packaging/npm/package.json"))).files;
    for (const file of ["cli/mcp.cjs", "desktop/provider-usage.cjs", "desktop/plan-window-details.cjs", "desktop/prices.json"]) assert.ok(files.includes(file), file);
    assert.ok(files.includes("THIRD_PARTY_NOTICES.md"));
    assert.equal(readFileSync(join(dir, "packaging/npm/THIRD_PARTY_NOTICES.md"), "utf8"), source["THIRD_PARTY_NOTICES.md"]);
    for (const file of ["cli/mcp.cjs", "desktop/provider-usage.cjs", "desktop/plan-window-details.cjs", "desktop/prices.json"]) {
      rmSync(join(dir, file));
      const missing = spawnSync(process.execPath, [join(dir, "packaging/npm/prepare.cjs")], { encoding: "utf8", env });
      assert.notEqual(missing.status, 0, file);
      assert.ok(missing.stderr.includes(file), missing.stderr);
      writeFileSync(join(dir, file), source[file]);
    }
    for (const command of ["limits", "mcp"]) {
      const result = spawnSync(process.execPath, [join(dir, "packaging/npm/cli/usage-harbor.cjs"), command], { encoding: "utf8", env });
      assert.equal(result.status, 0, result.stderr);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
