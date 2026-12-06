"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, cpSync, mkdirSync, writeFileSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");

const root = join(__dirname, "..");
for (const eol of ["\n", "\r\n"]) test(`release checksums fill ${eol.length === 1 ? "LF" : "CRLF"} manifests and reject incomplete input`, () => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-manifests-"));
  try {
    cpSync(join(root, "packaging"), join(dir, "packaging"), { recursive: true });
    for (const file of ["packaging/winget/ArittraBag.UsageHarbor.yaml", "packaging/winget/ArittraBag.UsageHarbor.locale.en-US.yaml", "packaging/winget/ArittraBag.UsageHarbor.installer.yaml", "packaging/homebrew/usage-harbor.rb"]) {
      const path = join(dir, file);
      writeFileSync(path, readFileSync(path, "utf8").replace(/\r?\n/g, eol));
    }
    mkdirSync(join(dir, "scripts"));
    mkdirSync(join(dir, "desktop"));
    cpSync(join(root, "desktop/updater.cjs"), join(dir, "desktop/updater.cjs"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "3.4.5", homepage: require("../package.json").homepage }));
    cpSync(join(root, "scripts/fill-manifests.cjs"), join(dir, "scripts/fill-manifests.cjs"));
    const assets = ["Windows-x64.exe", "Windows-arm64.exe", "macOS-arm64.dmg", "macOS-x64.dmg"];
    const sums = join(dir, "SHA256SUMS.txt");
    const run = () => spawnSync(process.execPath, [join(dir, "scripts/fill-manifests.cjs"), "3.4.5", sums], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir } });
    writeFileSync(sums, assets.slice(0, 3).map((a, i) => `${String(i + 1).repeat(64)}  UsageHarbor-3.4.5-${a}`).join("\n") + "\n");
    assert.notEqual(run().status, 0);
    assert.notEqual(JSON.parse(readFileSync(join(dir, "packaging/npm/package.json"))).version, "3.4.5");
    writeFileSync(sums, assets.map((a, i) => `${String(i + 1).repeat(64)}  UsageHarbor-3.4.5-${a}`).join("\n") + "\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "9.9.9", homepage: require("../package.json").homepage }));
    assert.notEqual(run().status, 0);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "3.4.5", homepage: require("../package.json").homepage }));
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(readFileSync(join(dir, "packaging/npm/package.json"))).version, "3.4.5");
    const installer = readFileSync(join(dir, "packaging/winget/ArittraBag.UsageHarbor.installer.yaml"), "utf8");
    assert.match(installer, new RegExp(`InstallerSha256: ${"1".repeat(64)}`));
    assert.match(installer, new RegExp(`InstallerSha256: ${"2".repeat(64)}`));
    const cask = readFileSync(join(dir, "packaging/homebrew/usage-harbor.rb"), "utf8");
    assert.match(cask, new RegExp(`sha256 "${"3".repeat(64)}"`));
    assert.match(cask, new RegExp(`sha256 "${"4".repeat(64)}"`));
    for (const content of [installer, cask]) assert.equal(content.replaceAll(eol, "").includes("\n"), false);
    for (const file of ["ArittraBag.UsageHarbor.yaml", "ArittraBag.UsageHarbor.locale.en-US.yaml", "ArittraBag.UsageHarbor.installer.yaml"]) assert.match(readFileSync(join(dir, "packaging/winget", file), "utf8"), /PackageVersion: 3\.4\.5/);
    for (const value of [...installer.match(/https:\/\/\S+/g), ...cask.match(/https:\/\/[^" ]+\/releases\/download\/[^" ]+/g)]) assert.ok(value.startsWith("https://github.com/Arittra-Bag/UsageHarbor/releases/download/"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("CLI package requires a Node release with SQLite enabled", () => {
  const pkg = JSON.parse(readFileSync(join(root, "packaging/npm/package.json")));
  assert.equal(pkg.engines.node, "^22.13.0 || >=23.4.0");
});
