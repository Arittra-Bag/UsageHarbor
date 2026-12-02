"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

// Guards for real controls: the smoke test drives them in Electron, these catch a regression without it.
const read = file => readFileSync(join(__dirname, "..", "desktop", file), "utf8");
const html = read("index.html");
const js = read("app.js");

test("no native disclosure remains", () => {
  assert.doesNotMatch(html, /<(details|summary)\b/);
  assert.doesNotMatch(js, /el\("(details|summary)"/);
});

test("every on and off setting is a switch", () => {
  const boxes = [...html.matchAll(/<input type="checkbox"[^>]*>/g)].map(m => m[0]);
  assert.ok(boxes.length >= 6);
  for (const box of boxes) assert.match(box, /role="switch"/, box);
});

test("segmented controls are radio groups, so arrow keys move the choice", () => {
  const groups = [...html.matchAll(/<div class="segmented"[^>]*>([\s\S]*?)<\/div>/g)];
  assert.ok(groups.length >= 4);
  for (const [whole, inside] of groups) {
    assert.match(whole, /role="radiogroup"/);
    assert.doesNotMatch(inside, /<button/);
    assert.match(inside, /type="radio"/);
  }
});

test("chart cells carry a readout label, not a mouse-only title", () => {
  assert.doesNotMatch(js, /(bar|cell)\.title\s*=/);
  for (const id of ["chart", "calendar", "rhythm"]) {
    assert.match(html, new RegExp(`id="${id}-readout"`));
    assert.match(html, new RegExp(`id="${id}"[^>]*tabindex="0"`));
  }
});

test("the install line says No prompt on macOS and Windows only, as sudo can ask for a password on Linux", () => {
  // The lines are read out of app.js, so the test runs the code the window runs.
  const lines = js.match(/const windows = [^\n]+\n[\s\S]*?text\("install-note",[^\n]+/)[0];
  const note = platform => {
    let said;
    vm.runInNewContext(lines, { navigator: { platform }, text: (id, value) => { said = value; } });
    return said;
  };
  assert.deepStrictEqual(["MacIntel", "Win32", "Linux x86_64", "Linux aarch64"].map(note), [
    "No prompt: run this in Terminal to install or update.", "No prompt: run this in PowerShell to install or update.",
    "Run this in Terminal to install or update. sudo may ask for your password.", "Run this in Terminal to install or update. sudo may ask for your password."]);
});

test("a copy button says Copied, then turns back and clears only its own status line", () => {
  // The function is read out of app.js, so the test runs the code the window runs.
  const code = js.match(/function copied\(button\) \{[\s\S]*?\n\}/)[0];
  const timers = [];
  const cleared = [];
  const status = { textContent: "" };
  const classes = new Set();
  const button = { textContent: "Copy", classList: { add: name => classes.add(name), remove: name => classes.delete(name) } };
  const context = { button, get: () => status, say: value => { status.textContent = value; },
    setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout: id => cleared.push(id) };
  vm.runInNewContext(code + "\ncopied(button);", context);
  assert.deepStrictEqual([button.textContent, [...classes], status.textContent, timers.map(timer => timer.ms)], ["Copied", ["copied"], "Copied.", [1500]]);
  timers[0].fn();
  assert.deepStrictEqual([button.textContent, [...classes], status.textContent], ["Copy", [], ""]);
  // A second click restarts the timer, and a newer message on the status line stays when the label turns back.
  vm.runInNewContext("copied(button); copied(button);", context);
  assert.deepStrictEqual(cleared.slice(-1), [2]);
  status.textContent = "Saved.";
  timers[2].fn();
  assert.deepStrictEqual([button.textContent, status.textContent], ["Copy", "Saved."]);
});
