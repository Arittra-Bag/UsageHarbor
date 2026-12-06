"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const root = join(__dirname, "..");
const source = file => readFileSync(join(root, "desktop", file), "utf8");

test("release URLs follow the package homepage across update checks and validation", async () => {
  const homepage = "https://github.com/Example/Fixture";
  const downloads = `${homepage}/releases/download/`;
  const load = (file, dependencies) => {
    const module = { exports: {} };
    vm.runInNewContext(source(file), { module, require: name => dependencies[name] ?? require(name) });
    return module.exports;
  };
  const updater = load("updater.cjs", { "../package.json": { homepage } });
  const alerts = load("alerts.cjs", { "./updater.cjs": updater });
  const version = "3.4.5";
  const base = `${downloads}v${version}/`;
  const asset = name => ({ name, browser_download_url: base + name });
  const installer = asset(`UsageHarbor-${version}-Windows-x64.exe`);
  const sums = asset("SHA256SUMS.txt");
  assert.equal(alerts.installerFor([installer], "win32", "x64"), installer.browser_download_url);
  assert.equal(alerts.sumsFor([sums]), sums.browser_download_url);
  assert.equal(alerts.installerFor([{ ...installer, browser_download_url: base + "../../../evil.exe" }], "win32", "x64"), null);
  assert.equal(alerts.sumsFor([{ ...sums, browser_download_url: "https://example.com/SHA256SUMS.txt" }]), null);
  assert.equal(updater.releaseFiles({ version, download: installer.browser_download_url, sums: sums.browser_download_url }).download, installer.browser_download_url);

  const main = source("main.cjs");
  const releases = main.match(/const RELEASES = .*;/)[0];
  const check = main.match(/async function checkForUpdate\([\s\S]*?\n\}/)[0];
  let requested;
  const context = { require: name => name === "../package.json" ? { homepage } : require(name),
    fetch: async url => { requested = url; return { ok: true, json: async () => ({ tag_name: `v${version}`, html_url: `${homepage}/releases/tag/v${version}`, assets: [installer, sums] }) }; },
    settings: { checkUpdates: true, updatesCheckedAt: 0 }, saveSettings() {}, UPDATES_EVERY: 0, AbortSignal,
    isNewer: () => true, version: "1.0.0", process: { platform: "win32", arch: "x64" }, app: {},
    installerFor: alerts.installerFor, sumsFor: alerts.sumsFor, notifyNewRelease() {}, refreshSummary() {}, notify() {} };
  const result = await vm.runInNewContext(`${releases}\n${check}\ncheckForUpdate()`, context);
  assert.equal(requested, "https://api.github.com/repos/Example/Fixture/releases/latest");
  assert.equal(result.update.download, installer.browser_download_url);
  assert.equal(result.update.sums, sums.browser_download_url);
});
