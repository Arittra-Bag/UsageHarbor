"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { page, APP } = require("./page.cjs");

function renderCards(state) {
  const stub = page();
  vm.runInNewContext(APP, stub.window);
  stub.window.app.state = {
    limitSources: { claude: "claude-code", codex: "codex" },
    planSources: { anthropic: "claude-code", openai: "codex" },
    ...state,
  };
  stub.window.app.render();
  return stub.get("limit-list").children.map(card => card.children.map(node => String(node.textContent)));
}

test("plan spend and missing reading ignore un-added folders and honor default prices", () => {
  const accounts = [
    { id: "cl-def", kind: "claude", found: true, isDefault: true, added: true, seats: [] },
    { id: "cl-work", kind: "claude", found: true, isDefault: false, added: true, seats: [] },
    { id: "cx-def", kind: "codex", found: true, isDefault: true, added: true, seats: [{ seat: "cx-1" }] },
    { id: "cx-found", kind: "codex", found: true, isDefault: false, added: false, seats: [] },
  ];
  const limits = {
    claude: { kind: "actual", windows: [{ name: "5 hour", usedPercent: 20 }] },
    codex: { kind: "actual", seat: "cx-1", windows: [{ name: "5 hour", usedPercent: 30 }], bySeat: [{ seat: "cx-1", windows: [{ name: "5 hour", usedPercent: 30 }] }] },
  };

  // Case 1: Default per-account rows set alongside provider defaults
  const withDefaultRows = renderCards({
    accounts,
    plans: { anthropic: { monthly: 100 }, openai: { monthly: 20 } },
    planAccounts: [
      { provider: "anthropic", key: "anthropic:default", seat: null, monthly: 100 },
      { provider: "openai", key: "openai:default", seat: null, monthly: 20 },
    ],
    limits,
  });
  assert.ok(withDefaultRows[0].some(label => label.includes("Plan spend: $100.00/month.")));
  assert.ok(withDefaultRows[1].some(label => label.includes("Plan spend: $20.00/month.")));
  assert.ok(!withDefaultRows[1].some(label => label.includes("Some accounts have no current limit reading.")));

  // Case 2: Only provider defaults set, no custom account rows
  const providerDefaultsOnly = renderCards({
    accounts,
    plans: { anthropic: { monthly: 100 }, openai: { monthly: 20 } },
    planAccounts: [],
    limits,
  });
  assert.ok(providerDefaultsOnly[0].some(label => label.includes("Plan spend: $100.00/month.")));
  assert.ok(providerDefaultsOnly[1].some(label => label.includes("Plan spend: $20.00/month.")));
  assert.ok(!providerDefaultsOnly[1].some(label => label.includes("Some accounts have no current limit reading.")));

  // Case 3: No price set at all
  const unset = renderCards({
    accounts: [{ id: "cx-def", kind: "codex", found: true, isDefault: true, added: true, seats: [{ seat: "cx-1" }] }],
    plans: {},
    planAccounts: [],
    limits: { codex: limits.codex },
  });
  assert.ok(unset[0].some(label => label.includes("Plan spend: not set.")));
  assert.ok(!unset[0].some(label => label.includes("account prices incomplete")));

  // Case 4: Never double-count duplicate seat rows or mix default and seated rows
  const duplicateSeats = renderCards({
    accounts: [{ id: "cx-def", kind: "codex", found: true, isDefault: true, added: true, seats: [{ seat: "cx-1" }] }],
    plans: { openai: { monthly: 20 } },
    planAccounts: [
      { provider: "openai", seat: "cx-1", monthly: 100 },
      { provider: "openai", seat: "cx-1", monthly: 100 },
    ],
    limits: { codex: limits.codex },
  });
  assert.ok(duplicateSeats[0].some(label => label.includes("Plan spend: $100.00/month.")));

  const mixedDefaultAndSeat = renderCards({
    accounts: [{ id: "cx-def", kind: "codex", found: true, isDefault: true, added: true, seats: [{ seat: "cx-1" }] }],
    plans: { openai: { monthly: 20 } },
    planAccounts: [
      { provider: "openai", key: "openai:default", seat: null, monthly: 20 },
      { provider: "openai", seat: "cx-1", monthly: 100 },
    ],
    limits: { codex: limits.codex },
  });
  assert.ok(mixedDefaultAndSeat[0].some(label => label.includes("Plan spend: account prices incomplete.")));
});
