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
  const lines = js.match(/const windows = [^\n]+\n(?:\s*\/\/[^\n]*\n)*\s*text\("install-note",[^\n]+/)[0];
  const note = platform => {
    let said;
    vm.runInNewContext(lines, { navigator: { platform }, text: (id, value) => { said = value; } });
    return said;
  };
  assert.deepStrictEqual(["MacIntel", "Win32", "Linux x86_64", "Linux aarch64"].map(note), [
    "No prompt: run this in Terminal to install or update.", "No prompt: run this in PowerShell to install or update.",
    "Run this in Terminal to install or update. sudo may ask for your password.", "Run this in Terminal to install or update. sudo may ask for your password."]);
});
