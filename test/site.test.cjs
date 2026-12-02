"use strict";
// The landing page states the version and the tool count, so a release or a new source cannot leave them stale.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { SOURCES } = require("../desktop/sources.cjs");

const root = join(__dirname, "..");
const site = readFileSync(join(root, "site", "index.html"), "utf8");
const readme = readFileSync(join(root, "README.md"), "utf8");

test("the site badge names the version in package.json", () => {
  assert.match(site, new RegExp(`<span class="tag">v${require("../package.json").version.replaceAll(".", "\\.")}</span>`));
});

test("the site counts the same tools as README, and README counts every source", () => {
  const [, sources, tools] = readme.match(/^(\d+) sources cover (\d+) tools\./m);
  assert.equal(Number(sources), SOURCES.length);
  assert.ok(site.includes(`${tools} AI coding tools`));
  assert.ok(site.includes(`${tools - 6} more tools`), "six tools are named before the link");
});
