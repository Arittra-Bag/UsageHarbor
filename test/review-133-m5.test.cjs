"use strict";

// Regression test for the observed-tool total of the release review. Every fixture is synthetic.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { page, APP } = require("./page.cjs");
const { suggestions } = require("../desktop/planner.cjs");

test("an observed tool with unpriced calls never reads as a free or complete total", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  const at = new Date(now - 3600000).toISOString();
  const row = (source, model, cost) => ({ source, model, session: "s1", project: "p", input: 1000, cached: 0, output: 10, cost, at });
  const prices = { "fixture-priced": { provider: "fixture", input: 1, output: 2 } };
  const calls = [row("antigravity", "fixture-unpriced", null), row("gemini-cli", "fixture-unpriced", null), row("gemini-cli", "fixture-priced", 2),
    row("opencode", "fixture-free", 0)];
  const tools = suggestions({ calls, readings: [], prices, now, timeZone: "UTC", locale: "en-US" }).otherTools;
  const byTool = Object.fromEntries(tools.map(tool => [tool.source, tool]));
  assert.equal(byTool.antigravity.unpriced, 1);
  assert.equal(byTool["gemini-cli"].unpriced, 1);
  assert.equal(byTool.opencode.unpriced, 0);

  const stub = page();
  vm.runInNewContext(APP + "\n;globalThis.app.card = otherToolCard;", stub.window);
  const head = tool => stub.window.app.card(tool).children[0].children[1].textContent;
  const cell = tool => stub.window.app.card(tool).children[2].children[0].children[1].children[0].children[4].textContent;
  assert.equal(head(byTool.antigravity), "No price · 14 days");
  assert.equal(head(byTool["gemini-cli"]), "$2.00 · 1 call has no price · 14 days");
  assert.equal(head(byTool.opencode), "$0.00 · 14 days");
  assert.equal(cell(byTool.antigravity), "No price");
  // A model whose price is known to be zero shows $0.00, not No price.
  assert.equal(cell(byTool.opencode), "$0.00");
});

test("Model mix gives missing share and cache a plain placeholder", () => {
  const stub = page();
  vm.runInNewContext(APP + "\n;globalThis.app.card = otherToolCard;", stub.window);
  const model = { model: "fixture-unpriced", calls: 1, cost: null, cacheRate: null };
  const card = stub.window.app.card({ source: "antigravity", calls: 1, models: [model] });
  const cells = card.children[2].children[0].children[1].children[0].children;
  assert.equal(cells[2].textContent, "None");
  assert.equal(cells[3].textContent, "None");
});
