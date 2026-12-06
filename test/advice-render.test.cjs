"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { page, APP } = require("./page.cjs");

test("advice cards retain cost labels, text safety and session actions", () => {
  const stub = page();
  vm.runInNewContext(APP + "\n;globalThis.app.card = logAdviceCard; globalThis.app.onSession = fn => { showSession = fn; };", stub.window);
  let opened;
  stub.window.app.onSession(session => { opened = session; });
  const session = { id: "fixture", source: "tool", folder: "<fixture>" };
  const make = (cost, unpriced) => stub.window.app.card({ kind: "tiny-output", count: 1, cost, unpriced, sessions: [session] });
  const unavailable = make(null, true);
  assert.equal(unavailable.children[2].textContent, "Cost unavailable.");
  assert.equal(make(1, false).children[2].textContent, "Cost: $1.00.");
  assert.equal(make(1, true).children[2].textContent, "Known cost: $1.00 (some call costs unavailable).");
  const button = unavailable.children[3].children[0];
  assert.equal(button.textContent, "Session 1 · <fixture>");
  assert.equal(button.children.length, 0);
  button.listeners.click[0]();
  assert.equal(opened, session);
});


test("advice choice sends its named value", () => {
  const stub = page();
  const calls = [];
  stub.harbor.setSetting = (name, value) => { calls.push([name, value]); return Promise.resolve(); };
  vm.runInNewContext(APP, stub.window);
  stub.get("advice-level").listeners.change[0]({ target: { value: "more" } });
  assert.deepEqual(calls, [["adviceLevel", "more"]]);
});

test("advice cards explain the actual thresholds", () => {
  const stub = page();
  vm.runInNewContext(APP + "\n;globalThis.app.card = logAdviceCard;", stub.window);
  const base = { count: 1, cost: 0, sessions: [] };
  const tiny = stub.window.app.card({ ...base, kind: "tiny-output", thresholds: { output: 64, inputPrice: 2.5 } });
  assert.match(tiny.children[1].textContent, /1 to 64 tokens.*\$2\.50 per million/);
  const cache = stub.window.app.card({ ...base, kind: "low-cache", thresholds: { reuse: 0.35, minimums: [1024, 2048] } });
  assert.match(cache.children[1].textContent, /1,024.*2,048.*35%/);
});

test("changing advice level clears suggestions cache", async () => {
  const stub = page();
  stub.window.location.hash = "#suggestions";
  let suggestionCalls = 0;
  let shouldReject = false;
  stub.harbor.state = async () => ({ sources: [], settings: { adviceLevel: "balanced" }, models: [], projects: [], accounts: [], limits: {} });
  stub.harbor.suggestions = async () => {
    suggestionCalls += 1;
    return { ok: true, tools: [], advice: [] };
  };
  stub.harbor.setSetting = () => (shouldReject ? Promise.reject(new Error("save failed")) : Promise.resolve());
  vm.runInNewContext(APP + "\n;globalThis.app.loadSuggestions = loadSuggestions;", stub.window);
  const settle = () => new Promise(done => setTimeout(done, 0));

  await settle();
  assert.equal(suggestionCalls, 1);

  await stub.window.app.loadSuggestions();
  assert.equal(suggestionCalls, 1);

  stub.get("advice-level").listeners.change[0]({ target: { value: "off" } });
  await settle();
  assert.equal(suggestionCalls, 2);

  shouldReject = true;
  stub.get("advice-level").listeners.change[0]({ target: { value: "more" } });
  await settle();
  assert.equal(suggestionCalls, 2);

  shouldReject = false;
  stub.get("advice-level").listeners.change[0]({ target: { value: "balanced" } });
  await settle();
  assert.equal(suggestionCalls, 3);
});

test("the Advice level row sits first in a rows list, so no divider runs under the card heading", () => {
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const read = file => readFileSync(join(__dirname, "..", "desktop", file), "utf8");
  const html = read("index.html");
  const card = html.slice(html.indexOf('<section class="card" aria-labelledby="advice-title">'), html.indexOf("</section>", html.indexOf('aria-labelledby="advice-title"')));
  assert.match(card, /<\/h2>\s*<div class="rows">\s*<div class="line"><label for="advice-level">/);
  // The shared rule that drops the first row's divider, as in the other cards.
  assert.match(read("app.css"), /^\.line:first-child \{ border-top: 0; \}$/m);
});
