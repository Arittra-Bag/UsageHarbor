"use strict";
// A stand-in page for desktop/app.js: enough of the DOM for its render functions and listeners to run under node, so a
// test drives the code the window runs. Nodes keep what is set on them and draw nothing. The smoke test covers the look.
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

// The names from app.js the tests read or set. A fixed list, so no caller's text is ever run.
const EXPOSE = "renderChart, renderActivity, renderSwitch, set state(value) { state = value; }, get switchFlow() { return switchFlow; }";
const APP = readFileSync(join(__dirname, "..", "desktop", "app.js"), "utf8");

function page() {
  const nodes = new Map();
  const make = () => {
    const node = { children: [], dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} }, listeners: {}, hidden: false, textContent: "", value: "",
      addEventListener(type, fn) { (node.listeners[type] ??= []).push(fn); },
      append(...more) { node.children.push(...more); },
      replaceChildren(...more) { node.children = more; },
      contains: other => other === node,
      querySelectorAll: () => [] };
    // Any other method a render calls, as setAttribute or focus, does nothing here.
    return new Proxy(node, { get: (target, key) => key in target || typeof key === "symbol" ? target[key] : (target[key] = () => undefined) });
  };
  const get = id => nodes.get(id) ?? nodes.set(id, make()).get(id);
  // The handoff strip's two ends each hold a mark and a label.
  for (const id of ["flow-from", "flow-to"]) get(id).children = [make(), make()];
  const document = { getElementById: get, createElement: make, createElementNS: make, querySelectorAll: () => [], addEventListener() {}, activeElement: null };
  // Every call to main waits for ever unless the test answers it.
  const harbor = new Proxy({ onChange() {} }, { get: (target, key) => target[key] ?? (() => new Promise(() => {})) });
  const window = { document, harbor, navigator: { platform: "MacIntel" }, matchMedia: () => ({ matches: false, addEventListener() {} }),
    location: { hash: "#overview" }, history: { replaceState() {} }, addEventListener() {}, setInterval() {}, setTimeout, clearTimeout };
  window.window = window;
  vm.runInNewContext(APP + "\n;globalThis.app = { " + EXPOSE + " };", window, { filename: "app.js" });
  return { app: window.app, get, document, harbor };
}

module.exports = { page };
