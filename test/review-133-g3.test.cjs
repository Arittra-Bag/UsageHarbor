"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { page, APP } = require("./page.cjs");

const main = readFileSync(join(__dirname, "../desktop/main.cjs"), "utf8");
const tick = () => new Promise(resolve => setTimeout(resolve, 10));

function load(extra = {}) {
  const stub = page();
  Object.assign(stub.harbor, extra);
  vm.runInNewContext(APP + "\n;globalThis.app.renderPlanAccounts = renderPlanAccounts; globalThis.app.showSession = showSession;", stub.window, { filename: "app.js" });
  return stub;
}

test("main applies each pin edit to its saved list, so two quick removals both stay removed", () => {
  const setter = main.match(/function setSetting\(name, value\) \{[\s\S]*?\n\}/)[0];
  const validCompareModels = main.match(/function validCompareModels\([\s\S]*?\n\}/)[0];
  const options = Array.from({ length: 11 }, (_, i) => `m${i}`);
  const settings = { compareModels: ["m0", "m1"] };
  const context = { settings, notify() {}, saveSettings: value => Object.assign(settings, value), compareModelOptions: () => options };
  const set = vm.runInNewContext(validCompareModels + setter + "; setSetting", context);
  // Both clicks were made on the card drawn with [m0, m1].
  set("compareModels", { remove: "m0" });
  set("compareModels", { remove: "m1" });
  assert.deepEqual([...settings.compareModels], []);
  set("compareModels", { add: "m2" });
  set("compareModels", { add: "m2" });
  set("compareModels", { add: "m3" });
  assert.deepEqual([...settings.compareModels], ["m2", "m3"]);
  // A whole list still saves, and the cap and the price list still hold for an add.
  set("compareModels", options.slice(0, 10));
  assert.throws(() => set("compareModels", { add: "m10" }), /up to 10/);
  assert.throws(() => set("compareModels", { add: "unpriced" }), /up to 10/);
  assert.equal(settings.compareModels.length, 10);
});

test("project spend and model mix count every account's calls, while the cards keep the default account", () => {
  const body = main.match(/handler\("project-plan", (project => \{[\s\S]*?\n {2}\})\);/)[1];
  const calls = [
    { project: "/p", model: "m-default", source: "claude-code", cost: 1, agent: "main", account: null },
    { project: "/p", model: "m-added", source: "claude-code", cost: 3, agent: "subagent", account: "work" },
  ];
  const seen = [];
  const card = opts => { seen.push(opts.calls.length); return null; };
  const planner = { planHeadroom: card, runway: card, modelMix: card, handoff: card, cacheWaste: card, autoPick: () => null };
  const ledger = { plannerRows: (since, every) => ({ calls: every ? calls : calls.filter(call => !call.account), readings: [] }), branchCosts: () => [] };
  const run = vm.runInNewContext(`(${body})`, { ledger, planner, PLAN_DAYS: 30, catalog: { models: {} }, timeZone: "UTC", app: { getLocale: () => "en" } });
  const plan = JSON.parse(JSON.stringify(run("/p")));
  assert.deepEqual(plan.models.map(m => [m.model, m.cost]), [["m-added", 3], ["m-default", 1]]);
  assert.deepEqual(plan.subagentSummary, { mainCost: 1, subagentCost: 3 });
  assert.deepEqual(seen, [1, 1, 1, 1, 1]);
});

test("a saved account price stays editable when its account is the only row", () => {
  const stub = load();
  stub.window.app.state = { settings: {}, planAccounts: [{ key: "anthropic:work", provider: "anthropic", label: "work", monthly: 50, value: 0 }] };
  stub.window.app.renderPlanAccounts();
  assert.equal(stub.get("plan-accounts-toggle").hidden, false);
  assert.equal(stub.get("plan-accounts").hidden, false);
  // One row with no saved price still needs no editor.
  stub.window.app.state = { settings: {}, planAccounts: [{ key: "anthropic:default", provider: "anthropic", label: "default", monthly: null, value: 5 }] };
  stub.window.app.renderPlanAccounts();
  assert.equal(stub.get("plan-accounts-toggle").hidden, true);
});

test("clearing the only saved account price moves focus to the provider's price, not the page", async () => {
  const focused = [];
  const cleared = { key: "anthropic:default", provider: "anthropic", label: "default", monthly: null, value: 5 };
  const stub = load({
    // Main's redraw after the save: one row with no price, so the editor and its toggle hide.
    setPlan: async () => { stub.window.app.state = { settings: {}, planAccounts: [cleared] }; stub.window.app.renderPlanAccounts(); },
    state: async () => { throw new Error("not under test"); },
  });
  for (const id of ["plan-anthropic", "plan-accounts-toggle"]) stub.get(id).focus = () => focused.push(id);
  stub.window.app.state = { settings: {}, planAccounts: [{ ...cleared, monthly: 150 }] };
  stub.window.app.renderPlanAccounts();
  const form = stub.get("plan-accounts").children[1].children[1];
  form.children[0].children[0].value = "";
  form.listeners.submit[0]({ preventDefault() {} });
  await tick();
  assert.equal(stub.get("plan-accounts-toggle").hidden, true);
  assert.deepEqual(focused, ["plan-anthropic"]);
});

test("the locked phone picker shows the network phone view started on", () => {
  const stub = page();
  stub.window.phoneQr = require("../desktop/phone-qr.js").phoneQr;
  vm.runInNewContext(APP, stub.window, { filename: "app.js" });
  const networks = [{ name: "en0", address: "192.168.1.3", netmask: "255.255.255.0" }, { name: "en1", address: "10.0.0.4", netmask: "255.0.0.0" }];
  const value = n => JSON.stringify([n.name, n.address, n.netmask]);
  stub.window.app.state = { settings: {}, phoneInterfaces: networks, phone: null };
  stub.window.app.renderSettings();
  const toggle = stub.get("phone-view"), picker = stub.get("phone-interface");
  picker.value = value(networks[0]);
  toggle.checked = true;
  toggle.listeners.change[0]({ target: toggle });
  // The picker moves to the other network while main is still starting on the first.
  picker.value = value(networks[1]);
  stub.window.app.state = { settings: {}, phoneInterfaces: networks, phone: { url: "http://192.168.1.3:1/?token=x", address: value(networks[0]) } };
  stub.window.app.renderSettings();
  assert.equal(picker.value, value(networks[0]));
  assert.equal(picker.disabled, true);
});

test("main sends the network phone view serves on, and the picker keeps it after a reopen and Off", async () => {
  const networks = [{ name: "en0", address: "192.168.1.3", netmask: "255.255.255.0" }, { name: "en1", address: "10.0.0.4", netmask: "255.0.0.0" }];
  const value = n => JSON.stringify([n.name, n.address, n.netmask]);
  const body = main.match(/handler\("set-phone-view", (async \(enabled, address\) => \{[\s\S]*?\n {2}\})\);/)[1];
  const field = main.match(/\n {4}(phone: phoneView \?[^\r\n]*),\r?\n/)[1];
  const context = { phoneView: null, phoneChanging: false, notify() {}, networkInterfaces: () => ({}), query: {}, directory: "",
    phone: { localInterfaces: () => networks, start: async ({ address }) => ({ server: {}, url: `http://${address}:1/?token=x` }) } };
  const setPhoneView = vm.runInNewContext(`(${body})`, context);
  await setPhoneView(true, value(networks[1]));
  const sent = vm.runInNewContext(`({ ${field} })`, context).phone;
  assert.deepEqual({ ...sent }, { url: "http://10.0.0.4:1/?token=x", address: value(networks[1]) });

  // A new window: the picker was never touched, yet it shows the network in use.
  const stub = page();
  stub.window.phoneQr = require("../desktop/phone-qr.js").phoneQr;
  vm.runInNewContext(APP, stub.window, { filename: "app.js" });
  const toggle = stub.get("phone-view"), picker = stub.get("phone-interface");
  stub.window.app.state = { settings: {}, phoneInterfaces: networks, phone: sent };
  stub.window.app.renderSettings();
  assert.equal(picker.value, value(networks[1]));
  assert.equal(picker.disabled, true);
  // Off keeps the choice, so the switch stays usable.
  stub.window.app.state = { settings: {}, phoneInterfaces: networks, phone: null };
  stub.window.app.renderSettings();
  assert.equal(picker.value, value(networks[1]));
  assert.equal(picker.disabled, false);
  assert.equal(toggle.disabled, false);
  assert.equal(stub.get("phone-link").textContent, "Phone view is off.");
  // With nothing chosen, the switch still waits for a network.
  picker.value = "";
  stub.window.app.renderSettings();
  assert.equal(toggle.disabled, true);
});

test("a recent call with no known price reads No price, not $0.00", async () => {
  const stub = load({ sessionDetail: async () => ({ cost: 1, recentCalls: [
    { at: "2026-12-04T16:53:00.000Z", model: "priced", input: 10, output: 1, cost: 1 },
    { at: "2026-12-04T16:54:00.000Z", model: "unpriced", input: 10, output: 1, cost: null }] }) });
  stub.window.app.state = { settings: {} };
  stub.window.app.showSession({ id: "s1", source: "codex", folder: "app", cost: 1 });
  await tick();
  const section = stub.get("sheet-body").children.at(-1);
  const rows = section.children[1].children[0].children[1].children;
  assert.deepEqual(rows.map(row => row.children[3].textContent), ["$1.00", "No price"]);
});
