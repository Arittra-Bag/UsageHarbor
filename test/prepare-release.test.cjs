"use strict";
// The publish workflow runs scripts/prepare-release.py on the CI installers. Every installer must also land under a
// name without the version, so the site's releases/latest/download links never need to change.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

const python = spawnSync("python3", ["--version"]).status === 0;
const jobs = { "macos-arm64": "dmg", "macos-x64": "dmg", "windows-arm64": "exe", "windows-x64": "exe", "ubuntu-arm64": "deb", "ubuntu-x64": "deb" };
const stable = ["macOS-arm64.dmg", "macOS-x64.dmg", "Windows-arm64.exe", "Windows-x64.exe", "Ubuntu-arm64.deb", "Ubuntu-amd64.deb"];

test("prepare-release writes each installer with and without the version, all in SHA256SUMS.txt", { skip: !python && "python3 was not found" }, t => {
  const root = mkdtempSync(join(tmpdir(), "harbor-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [job, extension] of Object.entries(jobs)) {
    mkdirSync(join(root, "artifacts", `usage-harbor-${job}`), { recursive: true });
    writeFileSync(join(root, "artifacts", `usage-harbor-${job}`, `Usage Harbor-9.8.7-${job}.${extension}`), `bytes of ${job}`);
  }
  const run = spawnSync("python3", [join(__dirname, "..", "scripts", "prepare-release.py"), join(root, "artifacts"), join(root, "release"), "9.8.7"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const names = stable.flatMap(suffix => [`UsageHarbor-9.8.7-${suffix}`, `UsageHarbor-${suffix}`]);
  assert.deepEqual(readdirSync(join(root, "release")).sort(), [...names, "SHA256SUMS.txt"].sort());
  const sums = Object.fromEntries(readFileSync(join(root, "release", "SHA256SUMS.txt"), "utf8").trim().split("\n").map(line => line.split("  ").reverse()));
  for (const name of names) {
    const bytes = readFileSync(join(root, "release", name));
    assert.equal(sums[name], createHash("sha256").update(bytes).digest("hex"), name);
  }
  // A copy without the version holds the same bytes as its versioned file.
  for (const suffix of stable) assert.deepEqual(readFileSync(join(root, "release", `UsageHarbor-${suffix}`)), readFileSync(join(root, "release", `UsageHarbor-9.8.7-${suffix}`)));
});


const releaseNotes = () => readFileSync(join(__dirname, "..", "docs", "releases", "2.3.0.md"), "utf8");

test("2.3 release notes do not claim earlier exports or the session sheet", () => {
  assert.doesNotMatch(releaseNotes(), /CSV|session sheet|model mix|recent calls|subagent spend/i);
});

test("2.3 release notes include folder sync", () => {
  assert.match(releaseNotes(), /folder sync/i);
});

test("2.3 release notes name the prepared install channels", () => {
  const notes = releaseNotes();
  assert.match(notes, /^## Install$/m);
  for (const channel of ["npm", "Scoop", "winget", "Homebrew"]) assert.match(notes, new RegExp(channel, "i"));
});
