"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, cpSync, mkdirSync, writeFileSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");

const root = join(__dirname, "..");
test("release checksums fill every manifest and reject incomplete input", () => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-manifests-"));
  try {
    cpSync(join(root, "packaging"), join(dir, "packaging"), { recursive: true });
    mkdirSync(join(dir, "scripts"));
    cpSync(join(root, "scripts/fill-manifests.cjs"), join(dir, "scripts/fill-manifests.cjs"));
    const assets = ["Windows-x64.exe", "Windows-arm64.exe", "macOS-arm64.dmg", "macOS-x64.dmg"];
    const sums = join(dir, "SHA256SUMS.txt");
    const run = () => spawnSync(process.execPath, [join(dir, "scripts/fill-manifests.cjs"), "3.4.5", sums], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir } });
    writeFileSync(sums, assets.slice(0, 3).map((a, i) => `${String(i + 1).repeat(64)}  UsageHarbor-3.4.5-${a}`).join("\n") + "\n");
    assert.notEqual(run().status, 0);
    assert.equal(JSON.parse(readFileSync(join(dir, "packaging/scoop/usage-harbor.json"))).version, "0.0.0");
    writeFileSync(sums, assets.map((a, i) => `${String(i + 1).repeat(64)}  UsageHarbor-3.4.5-${a}`).join("\n") + "\n");
    assert.equal(run().status, 0);
    assert.equal(JSON.parse(readFileSync(join(dir, "packaging/npm/package.json"))).version, "3.4.5");
    const scoop = JSON.parse(readFileSync(join(dir, "packaging/scoop/usage-harbor.json")));
    assert.equal(scoop.version, "3.4.5");
    assert.equal(scoop.architecture["64bit"].hash, "1".repeat(64));
    assert.equal(scoop.architecture.arm64.hash, "2".repeat(64));
    const installer = readFileSync(join(dir, "packaging/winget/ArittraBag.UsageHarbor.installer.yaml"), "utf8");
    assert.match(installer, new RegExp(`InstallerSha256: ${"1".repeat(64)}`));
    assert.match(installer, new RegExp(`InstallerSha256: ${"2".repeat(64)}`));
    const cask = readFileSync(join(dir, "packaging/homebrew/usage-harbor.rb"), "utf8");
    assert.match(cask, new RegExp(`sha256 "${"3".repeat(64)}"`));
    assert.match(cask, new RegExp(`sha256 "${"4".repeat(64)}"`));
    for (const file of ["ArittraBag.UsageHarbor.yaml", "ArittraBag.UsageHarbor.locale.en-US.yaml", "ArittraBag.UsageHarbor.installer.yaml"]) assert.match(readFileSync(join(dir, "packaging/winget", file), "utf8"), /PackageVersion: 3\.4\.5/);
    for (const value of [scoop.architecture["64bit"].url, scoop.architecture.arm64.url, ...installer.match(/https:\/\/\S+/g), ...cask.match(/https:\/\/[^" ]+\/releases\/download\/[^" ]+/g)]) assert.ok(value.startsWith("https://github.com/Arittra-Bag/UsageHarbor/releases/download/"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
