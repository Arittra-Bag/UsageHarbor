"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const main = fs.readFileSync(path.join(__dirname, "../desktop/main.cjs"), "utf8");
const declarations = main.match(/^const DEFAULTS = [\s\S]*?(?=^const background =)/m)[0];
const SOURCES = require("../desktop/sources.cjs").SOURCES.map(({ id, name }) => [id, name]);
const readSettings = main.match(/function readSettings\(\) \{[\s\S]*?\n\}/)[0];
const setter = main.match(/function setSetting\(name, value\) \{[\s\S]*?\n\}/)[0];

test("run-out warning migrates old values and falls back for unknown values", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "harbor-settings-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const context = { directory, readFileSync: fs.readFileSync, join: path.join, SOURCES, remote: {} };
  const read = vm.runInNewContext(declarations + readSettings + "; readSettings", context);
  for (const [saved, expected] of [[{}, "auto"], [{ runOutAlert: true }, "auto"], [{ runOutAlert: false }, "off"],
    [{ runOutWarning: "early", runOutAlert: false }, "early"], [{ runOutWarning: "invalid", runOutAlert: false }, "auto"]]) {
    fs.writeFileSync(path.join(directory, "settings.json"), JSON.stringify(saved));
    const settings = read();
    assert.equal(settings.runOutWarning, expected);
    assert.equal(Object.hasOwn(settings, "runOutAlert"), false);
  }
});

test("run-out warning setter accepts only named choices", () => {
  const saved = [];
  const context = { SOURCES, saveSettings: value => saved.push(value.runOutWarning), notify() {} };
  const set = vm.runInNewContext(declarations + setter + "; setSetting", context);
  for (const value of ["off", "auto", "early"]) set("runOutWarning", value);
  for (const value of ["invalid", true, null, 0]) assert.throws(() => set("runOutWarning", value), /Unknown run-out warning/);
  assert.deepEqual(saved, ["off", "auto", "early"]);
});
