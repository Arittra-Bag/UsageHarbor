"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const helpers = import(pathToFileURL(path.join(__dirname, "../extensions/gnome/settings.js")));

test("finds the executable in order and respects an explicit path", async () => {
  const { findCli } = await helpers;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "harbor-gnome-"));
  try {
    const paths = ["path", "prefix/bin", "scoop/shims", "homebrew", ".local/bin"].map(dir => path.join(home, dir, "usage-harbor"));
    for (const file of paths) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "", { mode: 0o755 }); }
    const executable = file => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } };
    const options = { path: path.dirname(paths[0]), home, prefix: path.join(home, "prefix"), scoop: path.join(home, "scoop"), homebrew: [path.dirname(paths[3])], executable };
    assert.equal(findCli({ ...options, override: paths[4] }), paths[4]);
    assert.equal(findCli({ ...options, override: path.join(home, "missing") }), null);
    for (const file of paths) { assert.equal(findCli(options), file); fs.chmodSync(file, 0o644); }
    assert.equal(findCli(options), null);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("refresh choices fall back to five minutes", async () => {
  const { refreshMinutes } = await helpers;
  for (const value of [1, 3, 5, 15]) assert.equal(refreshMinutes(value), value);
  for (const value of [0, 2, 60, null, "1"]) assert.equal(refreshMinutes(value), 5);
});
