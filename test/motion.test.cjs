"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

// The window's eased tween, read out of app.js so the test runs the code the window runs.
const js = readFileSync(join(__dirname, "..", "desktop", "app.js"), "utf8");
const ease = vm.runInNewContext(js.match(/function ease\(x\) \{[\s\S]*?\n\}/)[0] + "; ease");
const css = readFileSync(join(__dirname, "..", "desktop", "app.css"), "utf8");

test("the rolling numbers follow cubic-bezier(0.2, 0, 0, 1)", () => {
  assert.ok(Math.abs(ease(0)) < 1e-6);
  assert.ok(Math.abs(ease(1) - 1) < 1e-6);
  // Fast start, soft landing: about 61% of the change is done a quarter of the way in.
  assert.ok(Math.abs(ease(0.25) - 0.607) < 0.005, String(ease(0.25)));
  assert.ok(Math.abs(ease(0.5) - 0.875) < 0.01, String(ease(0.5)));
  let last = 0;
  for (let i = 1; i <= 100; i++) {
    const value = ease(i / 100);
    assert.ok(value >= last && value <= 1 + 1e-6, `not monotonic at ${i / 100}`);
    last = value;
  }
});

test("the stylesheet uses the same curve and the motion tokens", () => {
  assert.match(css, /--ease: cubic-bezier\(0\.2, 0, 0, 1\)/);
  for (const [token, ms] of [["quick", 160], ["morph", 220], ["roll", 240], ["draw", 200], ["travel", 240]]) {
    assert.match(css, new RegExp(`--t-${token}: ${ms}ms`));
  }
  assert.doesNotMatch(css.replace(/--ease: cubic-bezier\(0\.2, 0, 0, 1\)/, ""), /cubic-bezier|ease-(in|out)|\d+ms ease\b/);
});

test("ambient background animation pauses when unfocused or hidden", () => {
  const { page, APP } = require("./page.cjs");
  assert.match(css, /body\.ambient-paused \.ambient-flow::before,\s*body\.ambient-paused \.ambient-flow::after \{\s*animation-play-state: paused;\s*\}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);

  const stub = page();
  const winListeners = {};
  const docListeners = {};
  const classes = new Set();
  let focused = false;
  stub.document.hidden = false;
  stub.document.hasFocus = () => focused;
  stub.document.body.classList = { toggle: (name, force) => (force ? classes.add(name) : classes.delete(name)) };
  stub.document.addEventListener = (type, fn) => { (docListeners[type] ??= []).push(fn); };
  stub.window.addEventListener = (type, fn) => { (winListeners[type] ??= []).push(fn); };

  vm.runInNewContext(APP, stub.window);
  assert.equal(classes.has("ambient-paused"), true);

  focused = true;
  for (const fn of winListeners.focus ?? []) fn();
  assert.equal(classes.has("ambient-paused"), false);

  focused = false;
  for (const fn of winListeners.blur ?? []) fn();
  assert.equal(classes.has("ambient-paused"), true);

  focused = true;
  for (const fn of winListeners.focus ?? []) fn();
  stub.document.hidden = true;
  for (const fn of docListeners.visibilitychange ?? []) fn();
  assert.equal(classes.has("ambient-paused"), true);

  for (const fn of winListeners.focus ?? []) fn();
  assert.equal(classes.has("ambient-paused"), true);

  stub.document.hidden = false;
  for (const fn of docListeners.visibilitychange ?? []) fn();
  assert.equal(classes.has("ambient-paused"), false);
});

test("a theme switch turns colour fades off until the new scheme has painted, then back on for hover", () => {
  const { page, APP } = require("./page.cjs");
  assert.match(css, /\.theme-switch \*, \.theme-switch ::before, \.theme-switch ::after \{ transition: none !important; \}/);
  const stub = page();
  const classes = new Set();
  const frames = [];
  const schemes = [];
  const radio = { value: "dark", listeners: {}, addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); } };
  stub.document.documentElement = { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } };
  stub.document.querySelectorAll = selector => (selector === "[name=theme]" ? [radio] : []);
  stub.window.requestAnimationFrame = fn => frames.push(fn);
  stub.window.matchMedia = query => ({ matches: false, addEventListener: (type, fn) => { if (/color-scheme/.test(query)) schemes.push(fn); } });
  vm.runInNewContext(APP, stub.window);

  // The click sets it before main changes the theme, and it stays while the change is on its way.
  radio.listeners.change[0]();
  assert.equal(classes.has("theme-switch"), true);
  // The new scheme lands: it holds for that frame and the next, then hover fades are back.
  for (const fn of schemes) fn();
  assert.equal(classes.has("theme-switch"), true);
  frames.shift()();
  assert.equal(classes.has("theme-switch"), true);
  frames.shift()();
  assert.equal(classes.has("theme-switch"), false);
});
