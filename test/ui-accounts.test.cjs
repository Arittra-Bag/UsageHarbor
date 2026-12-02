"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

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

test("Claude shows each seat's tier as its plan, and each bridge control names its folder", () => {
  const cut = (from, to) => js.slice(js.indexOf(from), js.indexOf(to, js.indexOf(from)));
  const code = [cut("const capital", "\n// Short age"), cut("const seatHome", "\n// Folder label"), cut("const bridgeFolder", "\n// One control")].join("\n");
  // Three Claude folders, one with no login yet, and a Codex home.
  const state = { accounts: [
    { kind: "claude", label: "default", isDefault: true, seats: [{ seat: "h1", seatTier: "max" }] },
    { kind: "claude", label: "work", isDefault: false, seats: [{ seat: "h2", seatTier: "standard" }] },
    { kind: "claude", label: "lab", isDefault: false, seats: [] },
    { kind: "codex", label: "default", isDefault: true, seats: [] }] };
  const run = expression => JSON.parse(vm.runInNewContext(`${code}\nJSON.stringify(${expression})`, { state }));
  assert.deepStrictEqual(run(`[planLabel("claude", { plan: null, seat: "h1" }), planLabel("claude", { plan: null, seat: "h2" }),
    planLabel("claude", { kind: "estimate", plan: null }), planLabel("claude", { plan: null, seat: "gone" }), planLabel("codex", { plan: "pro" }),
    planLabel("codex", { plan: null }), planLabel("claude", undefined)]`),
  ["Max plan", "Standard plan", "Max plan", "", "Pro plan", "", "Max plan"]);
  assert.deepStrictEqual(run(`[bridgeName({ isDefault: true, label: "default", installed: false }), bridgeName({ isDefault: false, label: "work", installed: true }),
    bridgeName({ isDefault: false, label: "lab", installed: false })]`), ["Show real limits from the default Claude Code folder",
    "Undo the limits line in the work Claude Code folder", "Show real limits from the lab Claude Code folder"]);
  // Both plan labels go through the helper, so the Claude card and its Suggestions card agree.
  assert.equal(js.match(/planLabel\(/g).length, 3);
});

test("Sources and settings starts every path at ~", () => {
  const settings = js.slice(js.indexOf("function renderSettings"), js.indexOf("function renderThresholds"));
  assert.ok(settings.length > 0);
  // Every folder shown in code type goes through tilde, so a screenshot never carries the user name.
  const folders = [...settings.matchAll(/el\("code", null, ([^)]*\b(?:path|dir|roots)\b[^)]*)\)/g)];
  assert.ok(folders.length >= 3);
  for (const match of folders) assert.match(match[1], /^tilde\(/, match[0]);
});
