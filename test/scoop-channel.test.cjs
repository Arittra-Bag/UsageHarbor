"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const updater = require("../desktop/updater.cjs");
const root = join(__dirname, "..");

test("Scoop paths never offer the NSIS updater", () => {
  for (const execPath of ["C:\\Users\\Example\\scoop\\apps\\usage-harbor\\current\\Usage Harbor.exe", "C:\\ProgramData\\scoop\\apps\\usage-harbor\\2.3.0\\Usage Harbor.exe", "D:/Tools/apps/USAGE-HARBOR/current/Usage Harbor.exe", "C:\\tools\\apps\\usage-harbor\\current\\app\\Usage Harbor.exe"]) {
    assert.equal(updater.isScoop("win32", execPath), true);
    assert.equal(updater.inPlace({ platform: "win32", isPackaged: true, execPath }), null);
  }
  for (const execPath of ["C:\\Users\\Example\\AppData\\Local\\Programs\\usage-harbor\\Usage Harbor.exe", "C:\\tools\\apps\\other\\current\\Usage Harbor.exe", "C:\\tools\\apps\\usage-harbor\\current\\other.exe"]) {
    assert.equal(updater.isScoop("win32", execPath), false);
    assert.deepEqual(updater.inPlace({ platform: "win32", isPackaged: true, execPath }), { kind: "nsis" });
  }
  assert.equal(updater.isScoop("linux", "/tools/apps/usage-harbor/current/Usage Harbor.exe"), false);
});

test("Scoop update action rejects before any download or installer handover", async () => {
  const source = readFileSync(join(root, "desktop/main.cjs"), "utf8");
  const canRestart = source.match(/function canRestart\(\) \{[\s\S]*?\n\}/)[0];
  const install = source.match(/async function installUpdate\(\) \{[\s\S]*?\n\}/)[0];
  const calls = [];
  const context = { settings: { latestRelease: { version: "3.0.0", sums: "fixture" } }, version: "2.0.0", isNewer: () => true,
    process: { platform: "win32", execPath: "C:\\Users\\Example\\scoop\\apps\\usage-harbor\\current\\Usage Harbor.exe" },
    app: { isPackaged: true, quit: () => calls.push("quit") }, accessSync: () => {}, fsConstants: { W_OK: 2 },
    updater: { ...updater, fetchVerified: () => calls.push("download"), handOver: () => calls.push("handover") } };
  const action = vm.runInNewContext(`${canRestart}\n${install}\ninstallUpdate`, context);
  await assert.rejects(action(), /This copy cannot update itself/);
  assert.deepEqual(calls, []);
});

test("Scoop update banner gives the package manager command", () => {
  const source = readFileSync(join(root, "desktop/app.js"), "utf8");
  const words = vm.runInNewContext(source.match(/function updateWords\([\s\S]*?\n\}/)[0] + "; updateWords");
  const result = words({ version: "3.0.0", scoop: true, scoopCommand: "scoop update fixture" }, "Win32");
  assert.doesNotMatch(result.note, /scoop update fixture/);
  assert.equal(result.note, "Run this in PowerShell to update.");
  assert.equal(result.command, "scoop update fixture");
});

test("Scoop manifest receives fixture checksums and only extracts the payload", () => {
  const hashes = ["1", "2", "3", "4"].map(value => value.repeat(64));
  const assets = ["Windows-x64.exe", "Windows-arm64.exe", "macOS-arm64.dmg", "macOS-x64.dmg"];
  const sums = assets.map((asset, i) => `${hashes[i]}  UsageHarbor-3.4.5-${asset}`).join("\n") + "\n";
  const writes = new Map();
  const fs = { readFileSync: (file, ...args) => file === "/fixture/SHA256SUMS.txt" ? sums : readFileSync(file, ...args), writeFileSync: (file, value) => writes.set(file, value) };
  const source = readFileSync(join(root, "scripts/fill-manifests.cjs"), "utf8");
  vm.runInNewContext(source, { require: name => name === "node:fs" ? fs : name === "../package.json" ? { version: "3.4.5" } : require(name), __dirname: join(root, "scripts"), process: { argv: ["node", "script", "3.4.5", "/fixture/SHA256SUMS.txt"] } });
  const scoop = JSON.parse(writes.get(join(root, "packaging/scoop/usage-harbor.json")));
  assert.equal(scoop.version, "3.4.5");
  for (const [arch, i] of [["64bit", 0], ["arm64", 1]]) {
    assert.equal(scoop.architecture[arch].hash, hashes[i]);
    assert.equal(scoop.architecture[arch].url, `https://github.com/Arittra-Bag/UsageHarbor/releases/download/v3.4.5/UsageHarbor-3.4.5-${assets[i]}#/setup.exe`);
  }
  assert.equal(scoop.shortcuts[0][0], "Usage Harbor.exe");
  assert.equal(scoop.installer.script.filter(line => line.includes("Expand-7zipArchive")).length, 2);
  assert.doesNotMatch(scoop.installer.script.join("\n"), /Start-Process|Uninstall/i);
  assert.equal(scoop.uninstaller.script, 'Remove-Item -LiteralPath "$dir\\setup.exe" -Force');
});

test("release notifications keep Scoop and installer actions distinct", () => {
  const source = readFileSync(join(root, "desktop/main.cjs"), "utf8");
  const code = source.match(/function notifyNewRelease\([\s\S]*?\n\}/)[0];
  for (const [scoop, restart, download, body, action] of [
    [true, false, true, "Update with scoop update usage-harbor", "window"],
    [false, true, true, "Open Usage Harbor to update and restart.", "window"],
    [false, false, true, "Click to download the installer for this computer.", "download"],
    [false, false, false, "Click to see what is new.", "download"],
  ]) {
    const calls = [];
    const context = { saveSettings: value => calls.push(value.notifiedRelease), canRestart: () => restart,
      updater: { isScoop: () => scoop, SCOOP_UPDATE: "scoop update usage-harbor" }, process: { platform: "win32", execPath: "fixture" },
      showWindow: () => calls.push("window"), openUpdate: () => { calls.push("download"); return Promise.resolve(); },
      Notification: class { static isSupported() { return true; } constructor(value) { calls.push(value.body); } on(_name, fn) { this.click = fn; } show() { this.click(); } } };
    vm.runInNewContext(`${code}\nnotifyNewRelease("3.0.0", ${download}, true)`, context);
    assert.deepEqual(calls, ["3.0.0", body, action]);
  }
});
