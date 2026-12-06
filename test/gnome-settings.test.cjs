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
  const paths = ["path", "prefix/bin", "scoop/shims", "homebrew", ".local/bin"].map(dir => `${home}/${dir}/usage-harbor`);
  const files = new Set(paths);
  const options = { path: `${home}/path`, home, prefix: `${home}/prefix`, scoop: `${home}/scoop`, homebrew: [`${home}/homebrew`], executable: (...args) => { assert.equal(args.length, 1); return files.has(args[0]); } };
  assert.equal(findCli({ ...options, override: paths[4] }), paths[4]);
  assert.equal(findCli({ ...options, override: `${home}/missing` }), null);
  for (const file of paths) { assert.equal(findCli(options), file); files.delete(file); }
  assert.equal(findCli(options), null);
});

test("refresh choices fall back to five minutes", async () => {
  const { refreshMinutes } = await helpers;
  for (const value of [1, 3, 5, 15]) assert.equal(refreshMinutes(value), value);
  for (const value of [0, 2, 60, null, "1"]) assert.equal(refreshMinutes(value), 5);
});

test("indicator waits for the npm prefix before trying lower-priority paths", async () => {
  const vm = require("node:vm");
  const { findCli, refreshMinutes } = await helpers;
  const home = "/synthetic-home";
  {
    const prefix = `${home}/prefix`;
    const npmCli = `${prefix}/bin/usage-harbor`;
    const localCli = `${home}/.local/bin/usage-harbor`;
    const files = new Set([npmCli, localCli]);
    const source = fs.readFileSync(path.join(__dirname, "../extensions/gnome/extension.js"), "utf8")
      .replace(/\r?\n/g, "\r\n").replace(/^import .*;\r?\n/gm, "").replace("export default class", "class") + "\nUsageHarborExtension";
    for (const timeout of [false, true]) {
      const spawned = [];
      const timers = new Map();
      let nextTimer = 0;
      let npmCallback;
      let killed = false;
      const npm = { communicate_utf8_async: (_input, _cancel, callback) => { npmCallback = callback; }, communicate_utf8_finish: () => [true, prefix], get_successful: () => true, force_exit: () => { killed = true; } };
      const GLib = { PRIORITY_DEFAULT: 0, SOURCE_REMOVE: 0, FileTest: { IS_REGULAR: 1, IS_EXECUTABLE: 2 }, find_program_in_path: () => "/fake/npm", get_home_dir: () => home, getenv: () => "", file_test: file => files.has(file), timeout_add_seconds: (_priority, seconds, callback) => { const id = ++nextTimer; timers.set(id, { seconds, callback }); return id; }, source_remove: id => timers.delete(id) };
      const Gio = { SubprocessFlags: { STDOUT_PIPE: 1, STDERR_PIPE: 2, STDERR_SILENCE: 4 }, Subprocess: { new: args => { spawned.push(args[0]); return args[0] === "/fake/npm" ? npm : { communicate_utf8_async() {} }; } } };
      const Indicator = vm.runInNewContext(source, { Gio, GLib, Extension: class {}, findCli, refreshMinutes });
      const indicator = new Indicator();
      indicator.settings = { get_string: () => "" };
      indicator.readNpmPrefix();
      indicator.refresh();
      indicator.refresh();
      assert.deepEqual(spawned, ["/fake/npm"]);
      if (timeout) {
        [...timers.values()].find(timer => timer.seconds === 3).callback();
        assert.equal(killed, true);
        assert.deepEqual(spawned, ["/fake/npm", localCli]);
        npmCallback(npm, {});
        assert.equal(spawned.length, 2);
      } else {
        npmCallback(npm, {});
        assert.deepEqual(spawned, ["/fake/npm", npmCli]);
      }
    }
  }
});
