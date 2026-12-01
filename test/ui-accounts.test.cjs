"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

// Static guards for the accounts and switch parts of the window. The smoke test drives them in Electron.
const read = file => readFileSync(join(__dirname, "..", "desktop", file), "utf8");
const html = read("index.html");
const js = read("app.js");

test("the Add folder sheet takes its tools from the state, not a fixed list", () => {
  assert.match(html, /<select id="folder-tool"><\/select>/);
  assert.match(js, /state\.folderSources/);
});

test("the switch card only shows a command and copies a session on a click", () => {
  assert.match(html, /id="switch"[^>]*hidden/);
  assert.match(html, /data-copy="switch-command"/);
  // copySession is called from one place, the click handler of its button.
  assert.equal(js.match(/harbor\.copySession\(/g).length, 1);
  assert.match(js, /get\("switch-copy"\)\.addEventListener\("click"[\s\S]{0,400}harbor\.copySession\(/);
});

test("the limits card names seats without the email", () => {
  const names = js.slice(js.indexOf("const homeTitle"), js.indexOf("function seatRow"));
  assert.ok(names.length > 0);
  assert.doesNotMatch(names, /email/);
});
