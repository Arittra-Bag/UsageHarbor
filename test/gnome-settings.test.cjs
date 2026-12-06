"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const helpers = import(pathToFileURL(path.join(__dirname, "../extensions/gnome/settings.js")));

test("finds the executable in order and respects an explicit path", async () => {
  const { findCli } = await helpers;
  const home = "/synthetic-home";
  const paths = ["path", "prefix/bin", "nvm", ".npm-global/bin", ".volta/bin", "scoop/shims", "homebrew", ".local/bin"].map(dir => `${home}/${dir}/usage-harbor`);
  const files = new Set(paths);
  const options = { path: `${home}/path`, home, prefix: `${home}/prefix`, nvmBin: `${home}/nvm`, scoop: `${home}/scoop`, homebrew: [`${home}/homebrew`], executable: (...args) => { assert.equal(args.length, 1); return files.has(args[0]); } };
  assert.equal(findCli({ ...options, override: paths[7] }), paths[7]);
  assert.equal(findCli({ ...options, override: `${home}/missing` }), null);
  for (const file of paths) { assert.equal(findCli(options), file); files.delete(file); }
  assert.equal(findCli(options), null);
  assert.equal(findCli({ ...options, override: "relative/usage-harbor", executable: () => true }), null);
  assert.equal(findCli({ ...options, path: "relative", home: "relative", prefix: "relative", nvmBin: "relative", scoop: "relative", homebrew: [], executable: () => true }), null);
});

test("refresh choices fall back to five minutes", async () => {
  const { refreshMinutes } = await helpers;
  for (const value of [1, 3, 5, 15]) assert.equal(refreshMinutes(value), value);
  for (const value of [0, 2, 60, null, "1"]) assert.equal(refreshMinutes(value), 5);
});

test("indicator starts the discovered CLI and handles timeout and disable", async () => {
  const vm = require("node:vm");
  const { findCli, refreshMinutes } = await helpers;
  const home = "/synthetic-home";
  const cli = `${home}/prefix/bin/usage-harbor`;
  const source = fs.readFileSync(path.join(__dirname, "../extensions/gnome/extension.js"), "utf8")
    .replace(/^import .*;\r?\n/gm, "").replace("export default class", "class") + "\nUsageHarborExtension";
  const spawned = [];
  const timers = new Map();
  let nextTimer = 0;
  const GLib = { PRIORITY_DEFAULT: 0, SOURCE_REMOVE: 0, FileTest: { IS_REGULAR: 1, IS_EXECUTABLE: 2 }, get_home_dir: () => home, getenv: key => key === "npm_config_prefix" ? `${home}/prefix` : "", file_test: file => file === cli, timeout_add_seconds: (_priority, seconds, callback) => { const id = ++nextTimer; timers.set(id, { seconds, callback }); return id; }, source_remove: id => timers.delete(id) };
  const Gio = { SubprocessFlags: { STDOUT_PIPE: 1, STDERR_PIPE: 2 }, Subprocess: { new: args => { const child = { args, communicate_utf8_async: (_input, _cancel, callback) => { child.callback = callback; }, communicate_utf8_finish: () => [true, "[]"], get_successful: () => !child.killed, force_exit: () => { child.killed = true; } }; spawned.push(child); return child; } } };
  const Indicator = vm.runInNewContext(source, { Gio, GLib, Extension: class {}, findCli, refreshMinutes, parseLimits: JSON.parse, formatLimits: () => ({ panel: "ok", lines: [] }) });
  const indicator = new Indicator();
  const shown = [];
  indicator.settings = { get_string: () => "", disconnect() {} };
  indicator.indicator = { destroy() {} };
  indicator.show = result => shown.push(result.panel);
  indicator.refresh();
  indicator.refresh();
  assert.deepEqual(Array.from(spawned[0].args), [cli, "limits", "--json"]);
  assert.equal(spawned.length, 1);
  const deadline = [...timers.values()].find(timer => timer.seconds === 30);
  assert.ok(deadline);
  deadline.callback();
  assert.equal(spawned[0].killed, true);
  spawned[0].callback(spawned[0], {});
  assert.equal(shown[0], "Usage: unavailable");
  assert.equal(spawned.length, 2);
  indicator.disable();
  assert.equal(spawned[1].killed, true);
  spawned[1].callback(spawned[1], {});
  assert.equal(shown.length, 1);
  assert.equal(timers.size, 1); // The simulated fired timer is removed by GLib itself.
});
