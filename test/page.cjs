"use strict";
// A stand-in page for desktop/app.js: enough of the DOM for its render functions and listeners to run under node, so a
// test drives the code the window runs. Nodes keep what is set on them and draw nothing. The smoke test covers the look.
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { SOURCES, LIMIT_SOURCES } = require("../desktop/sources.cjs");
const SUBSCRIPTION_SOURCES = Object.fromEntries(SOURCES.filter(source => source.subscriptionProvider).map(source => [source.subscriptionProvider, source.id]));

// app.js with the names the tests read or set handed out on globalThis.app. A test runs it against page().window.
const APP = readFileSync(join(__dirname, "..", "desktop", "limit-pace.js"), "utf8") + "\n"
  + readFileSync(join(__dirname, "..", "desktop", "app.js"), "utf8")
  + `\n;globalThis.app = { render, renderChart, renderActivity, renderSwitch, renderSettings, set state(value) { state = { limitSources: ${JSON.stringify(LIMIT_SOURCES)}, planSources: ${JSON.stringify(SUBSCRIPTION_SOURCES)}, ...value }; }, get switchFlow() { return switchFlow; } };`;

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
  const document = { getElementById: get, createElement: make, createElementNS: make, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, activeElement: null, body: make() };
  // Every call to main waits for ever unless the test answers it.
  const harbor = new Proxy({ onChange() {} }, { get: (target, key) => target[key] ?? (() => new Promise(() => {})) });
  const window = { document, harbor, CSS: { escape: value => String(value) }, navigator: { platform: "MacIntel" }, matchMedia: () => ({ matches: false, addEventListener() {} }),
    location: { hash: "#overview" }, history: { replaceState() {}, pushState(_state, _title, url) { if (typeof url === "string" && url.startsWith("#")) window.location.hash = url; } }, addEventListener() {}, setInterval() {}, setTimeout, clearTimeout, scrollTo() {} };
  window.window = window;
  return { window, get, document, harbor };
}

module.exports = { page, APP };
