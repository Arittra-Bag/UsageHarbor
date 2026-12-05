"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

// Guards for real controls: the smoke test drives them in Electron, these catch a regression without it.
// Windows checks files out with CRLF, so line ends are made LF before any pattern reads them.
const read = file => readFileSync(join(__dirname, "..", "desktop", file), "utf8").replace(/\r\n/g, "\n");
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

test("the update banner's words fit each system and each way to update", () => {
  // The function is read out of app.js, so the test runs the code the window runs.
  const words = vm.runInNewContext(js.match(/function updateWords\([\s\S]*?\n\}/)[0] + "; updateWords");
  const systems = ["MacIntel", "Win32", "Linux x86_64", "Linux aarch64"];
  // The download: sudo can ask for a password on Linux, so only macOS and Windows say No prompt.
  assert.deepStrictEqual(systems.map(platform => words({ version: "9.0.0" }, platform).note), [
    "Or skip the download, and the prompt: run this in Terminal to install or update.", "No prompt: run this in PowerShell to install or update.",
    "Run this in Terminal to install or update. sudo may ask for your password.", "Run this in Terminal to install or update. sudo may ask for your password."]);
  // The macOS download note ties the Privacy & Security step to the download.
  assert.match(words({ version: "9.0.0" }, "MacIntel").text, /With the download, quit Usage Harbor[^"]*Privacy & Security/);
  assert.equal(words({ version: "9.0.0" }, "Win32").text, "Usage Harbor 9.0.0 is out.");
  // Update and restart makes no system prompt, so its text drops the Privacy & Security step and the line is the other way.
  const restart = words({ version: "9.0.0", restart: true }, "MacIntel");
  assert.doesNotMatch(restart.text, /Privacy & Security/);
  assert.match(restart.text, /checks it against the release's checksums/);
  assert.equal(restart.note, "Or run this in Terminal to install or update.");
  assert.equal(words({ version: "9.0.0", restart: true }, "Win32").note, "Or run this in PowerShell to install or update.");
  assert.match(words({ version: "9.0.0", restart: true }, "Win32").command, /^irm /);
  // A failure says what went wrong once, ends in one full stop and says nothing changed.
  assert.equal(words({ version: "9.0.0", restart: true, error: "GitHub answered 404 for SHA256SUMS.txt." }, "MacIntel").text,
    "Usage Harbor 9.0.0 is out. The update did not finish: GitHub answered 404 for SHA256SUMS.txt. Nothing changed. Try again, or use the line below.");
  assert.match(words({ version: "9.0.0", restart: true, error: "fetch failed" }, "Win32").text, /fetch failed\. Nothing changed/);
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

test("a failed copy says so and names the shortcut for this system", () => {
  const code = js.match(/const copyFailed = [^\n]+/)[0];
  const said = platform => vm.runInNewContext(code + "; copyFailed()", { navigator: { platform } });
  assert.deepStrictEqual(["MacIntel", "Win32", "Linux x86_64"].map(said), ["Copy did not work. Select the text and press Command+C.",
    "Copy did not work. Select the text and press Ctrl+C.", "Copy did not work. Select the text and press Ctrl+C."]);
  // A failed copy leaves the selection in place for the shortcut, and only a real copy says Copied.
  assert.match(js, /if \(filled && !document\.execCommand\("copy"\)\) return say\(copyFailed\(\), true\);\n  if \(filled\) copied\(button\);/);
});

test("the plan value never reads 0.0×, small values keep two significant digits", () => {
  const planRatio = vm.runInNewContext(js.match(/function planRatio\(ratio\) \{[\s\S]*?\n\}/)[0] + "; planRatio");
  assert.deepStrictEqual([0.0228, 0.02, 0.0004, 0, 0.1, 0.94, 3.26].map(planRatio), ["0.023", "0.02", "0.0004", "0", "0.1", "0.9", "3.3"]);
});

test("weekend lines wait for two full weeks of history", () => {
  const lines = js.match(/const weeks = \(insights\.historyDays[\s\S]*?\);\n/)[0];
  const note = (historyDays, share) => {
    let said;
    vm.runInNewContext(lines, { insights: { historyDays }, share, busiest: { share: 0.5 }, percent: v => Math.round(v * 100) + "%",
      text: (id, value) => { said = value; } });
    return said.split(". ").slice(1).join(". ");
  };
  assert.deepStrictEqual([note(1, 0), note(14, 0), note(15, 0), note(15, 0.3)],
    ["Weekday patterns show after two full weeks.", "Weekday patterns show after two full weeks.", "Weekends are quiet.", "Weekends carry 30%."]);
});

test("onboarding with no tools found says so and what to do next", () => {
  const code = js.match(/function renderOnboarding\(\) \{[\s\S]*?\n\}/)[0];
  const said = {};
  const node = () => ({ replaceChildren() {}, checked: false, disabled: false, hidden: false });
  const run = sources => vm.runInNewContext(code + "; renderOnboarding()", { state: { sources }, get: node, text: (id, value) => { said[id] = value; },
    foundItem: () => ({}), readingText: () => "", plural: (n, one, many) => `${n} ${n === 1 ? one : many}` });
  run([{ id: "codex", name: "Codex", found: false }]);
  assert.deepStrictEqual([said["ob-title"], /add it under Sources and settings/.test(said["ob-lede"])], ["No AI tool logs found yet.", true]);
  run([{ id: "codex", name: "Codex", found: true, files: 1, rows: 2 }]);
  assert.equal(said["ob-title"], "Your AI usage, already counted.");
  assert.match(html, /<h1 id="ob-title">/);
});

test("By model keeps a model with no price, marked No price, and the empty states count calls, not cost", () => {
  const code = js.match(/function renderModels\(\) \{[\s\S]*?\n\}/)[0];
  const said = {};
  const items = [];
  const rankItem = (name, sub) => {
    const parts = { ".name": { append() {} }, ".cost": { textContent: "$0.00" } };
    const item = { name, sub, querySelector: selector => parts[selector] };
    items.push(item);
    return item;
  };
  vm.runInNewContext(code + "; renderModels()", { state: { models: [{ name: "claude-x", cost: 2, unpriced: 0, vital: true },
    { name: "claude-mystery-9", cost: 0, unpriced: 3, vital: false }, { name: "idle", cost: 0, unpriced: 0 },
    { name: "half-priced", cost: 1, unpriced: 32, tools: ["Kimi CLI"] }] },
  text: (id, value) => { said[id] = value; }, count: String, plural: (n, one, many) => `${n} ${n === 1 ? one : many}`,
  get: () => ({ replaceChildren() {} }), shownRows: (id, rows) => rows, rankItem, makerLogo: () => null, el: () => ({}) });
  assert.deepStrictEqual(items.map(item => [item.name, item.querySelector(".cost").textContent]),
    [["claude-x", "$0.00"], ["claude-mystery-9", "No price"], ["half-priced", "$0.00"]]);
  // A model with some calls priced keeps its cost and says how many have none.
  assert.deepStrictEqual(items.map(item => item.sub), ["", "", "32 calls have no price · Kimi CLI"]);
  assert.equal(said["vital-note"], "1 of 2 models make up 80% of the cost");
  assert.match(js, /const calls = buckets\.reduce\(\(sum, b\) => sum \+ \(b\.calls \?\? 0\), 0\);/);
  assert.match(js, /const used = days\.filter\(d => d\.calls > 0\)\.length;/);
});

test("run-out switch exposes its checked state on render and change", () => {
  assert.match(html, /<input type="checkbox" role="switch" checked aria-checked="true" id="run-out-alert">/);
  const attributes = {};
  const control = { checked: false, setAttribute(name, value) { attributes[name] = value; }, addEventListener(name, fn) { this.listener = fn; } };
  const state = { settings: { runOutAlert: false }, limits: {} };
  const calls = [];
  const context = { state, get: () => control, document: { querySelectorAll: () => [] }, text() {},
    harbor: { setSetting: (...args) => calls.push(args) }, act: (button, fn) => fn() };
  const render = js.match(/const thresholdsOf = .*;\nfunction renderThresholds\(\) \{[\s\S]*?\n\}/)[0];
  const listener = js.match(/get\("run-out-alert"\)\.addEventListener\("change", event => \{[\s\S]*?\n\}\);/)[0];
  vm.runInNewContext(render + "\nrenderThresholds();\n" + listener, context);
  assert.equal(control.checked, false);
  assert.equal(attributes["aria-checked"], "false");
  control.checked = true;
  control.listener({ target: control });
  assert.equal(attributes["aria-checked"], "true");
  assert.deepStrictEqual(calls, [["runOutAlert", true]]);
  state.settings.runOutAlert = false;
  vm.runInNewContext("renderThresholds();", context);
  assert.equal(control.checked, false);
  assert.equal(attributes["aria-checked"], "false");
});
