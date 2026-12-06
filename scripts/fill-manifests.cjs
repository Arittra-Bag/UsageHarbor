"use strict";
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { DOWNLOADS } = require("../desktop/updater.cjs");
const packageVersion = require("../package.json").version;
const [version, sumsFile] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version || "") || !sumsFile || process.argv.length !== 4) throw new Error("Usage: node scripts/fill-manifests.cjs VERSION SHA256SUMS.txt");
if (version !== packageVersion) throw new Error("Release version does not match package.json.");
const sums = new Map();
for (const line of readFileSync(sumsFile, "utf8").split(/\r?\n/)) {
  if (!line) continue;
  const match = /^([a-fA-F0-9]{64}) {2}([^/\\]+)$/.exec(line);
  if (!match || sums.has(match[2])) throw new Error("Invalid or duplicate checksum.");
  sums.set(match[2], match[1].toLowerCase());
}
const root = join(__dirname, "..");
const assets = ["Windows-x64.exe", "Windows-arm64.exe", "macOS-arm64.dmg", "macOS-x64.dmg"];
const hashes = Object.fromEntries(assets.map(asset => {
  const hash = sums.get(`UsageHarbor-${version}-${asset}`);
  if (!hash) throw new Error(`Missing checksum for ${asset}.`);
  return [asset, hash];
}));
const scoopPath = "packaging/scoop/usage-harbor.json";
const scoop = JSON.parse(readFileSync(join(root, scoopPath), "utf8"));
scoop.version = version;
for (const [arch, suffix] of [["64bit", "Windows-x64.exe"], ["arm64", "Windows-arm64.exe"]]) {
  scoop.architecture[arch].url = `${DOWNLOADS}v${version}/UsageHarbor-${version}-${suffix}#/setup.exe`;
  scoop.architecture[arch].hash = hashes[suffix];
}
const npmPath = "packaging/npm/package.json";
const npmPackage = JSON.parse(readFileSync(join(root, npmPath), "utf8"));
npmPackage.version = packageVersion;
const files = new Map([[npmPath, JSON.stringify(npmPackage, null, 2) + "\n"], [scoopPath, JSON.stringify(scoop, null, 2) + "\n"]]);
for (const file of ["ArittraBag.UsageHarbor.yaml", "ArittraBag.UsageHarbor.locale.en-US.yaml", "ArittraBag.UsageHarbor.installer.yaml"]) {
  const path = `packaging/winget/${file}`;
  let text = readFileSync(join(root, path), "utf8").replace(/^PackageVersion: .+$/m, `PackageVersion: ${version}`);
  let replaced = 0;
  const downloadsPattern = DOWNLOADS.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  text = text.replace(new RegExp(`(InstallerUrl: ${downloadsPattern})v[^/]+/UsageHarbor-[^/]+-(Windows-(?:x64|arm64)\\.exe)(\\r?\\n)(\\s+InstallerSha256:) [a-fA-F0-9]{64}`, "g"),
    (_, prefix, asset, newline, label) => { replaced++; return `${prefix}v${version}/UsageHarbor-${version}-${asset}${newline}${label} ${hashes[asset]}`; });
  if (file.endsWith("installer.yaml") && replaced !== 2) throw new Error("Invalid winget installer manifest.");
  files.set(path, text);
}
const caskPath = "packaging/homebrew/usage-harbor.rb";
let cask = readFileSync(join(root, caskPath), "utf8").replace(/version "[^"]+"/, `version "${version}"`);
for (const [block, asset] of [["on_arm", "macOS-arm64.dmg"], ["on_intel", "macOS-x64.dmg"]]) {
  let replaced = false;
  cask = cask.replace(new RegExp(String.raw`(${block} do\r?\n\s+sha256 ")[a-fA-F0-9]{64}`), (_, prefix) => { replaced = true; return `${prefix}${hashes[asset]}`; });
  if (!replaced) throw new Error(`Invalid Homebrew ${block} hash.`);
}
files.set(caskPath, cask);
for (const [path, text] of files) writeFileSync(join(root, path), text);
