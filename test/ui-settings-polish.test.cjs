"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { page, APP } = require("./page.cjs");
const { phoneQr } = require("../desktop/phone-qr.js");

const html = readFileSync(join(__dirname, "../desktop/index.html"), "utf8");
const settle = () => new Promise(resolve => setImmediate(resolve));

test("run-out warning and Codex check frequency report their saved settings", async () => {
  const { window, get, harbor } = page();
  const saved = [];
  harbor.state = async () => ({ settings: {} });
  harbor.setSetting = async (key, value) => { saved.push([key, value]); };
  vm.runInNewContext(APP, window);
  get("status").textContent = "An older toast.";
  get("run-out-warning").listeners.change[0]({ target: { value: "off" } });
  await settle();
  assert.equal(get("status").textContent, "Run-out warning saved.");
  get("codex-check-every").listeners.change[0]({ target: { value: "hour" } });
  await settle();
  assert.equal(get("status").textContent, "Check frequency saved.");
  assert.deepEqual(saved, [["runOutWarning", "off"], ["codexCheckEvery", "hour"]]);
  harbor.setSetting = async () => { throw new Error("Could not save."); };
  get("codex-check-every").listeners.change[0]({ target: { value: "auto" } });
  await settle();
  assert.equal(get("status").textContent, "Could not save.");
});

test("the Codex and app update actions have distinct names and switch help is a description", () => {
  assert.match(html, /id="codex-check-now">Check Codex limits</);
  assert.match(html, /id="check-updates-now">Check for updates now</);
  for (const [id, name, extra] of [
    ["codex-check", "Codex check", ""], ["phone-view", "Phone view on this network", " phone-link"],
    ["provider-status", "Check provider status", ""], ["digest-auto", "Save a digest every Monday", " digest-folder-path"],
  ]) {
    assert.ok(html.includes(`id="${id}-label">${name}</span>`));
    assert.ok(html.includes(`id="${id}-help">`));
    assert.ok(html.includes(`id="${id}" aria-labelledby="${id}-label" aria-describedby="${id}-help${extra}"`));
  }
});

test("What's new shows On after a setting takes effect and restores the action when it is off", () => {
  const { window, get, document } = page();
  window.phoneQr = phoneQr;
  const targets = ["account-list", "provider-status", "phone-interface", "digest-auto"];
  const buttons = targets.map(newTarget => Object.assign(document.createElement("button"), { dataset: { newTarget } }));
  document.querySelectorAll = selector => selector === "[data-new-target]" ? buttons : [];
  get("account-list").disabled = false;
  get("digest-auto").disabled = false;
  const state = { whatsNew: true, settings: {}, phoneInterfaces: [{ name: "fixture" }] };
  vm.runInNewContext(APP, window);
  const draw = () => {
    window.app.state = state;
    window.app.render();
  };
  draw();
  for (const [index, id] of targets.entries()) {
    assert.match(html, new RegExp(`id="new-on-${id}" tabindex="-1" hidden>On</span>`));
    assert.equal(get("new-on-" + id).hidden, true);
    assert.equal(buttons[index].hidden, false);
  }

  document.activeElement = buttons[1];
  get("new-on-provider-status").focus = () => { document.activeElement = get("new-on-provider-status"); };
  state.settings = { providerStatus: true, digestAuto: true, digestFolder: "/fixture/digest" };
  state.accounts = [{ kind: "codex", codexCheck: true, label: "work", dir: "/fixture/work", seats: [] }];
  state.phone = { url: "http://192.168.1.3:1/?token=x", address: "fixture" };
  draw();
  for (const [index, id] of targets.entries()) {
    assert.equal(get("new-on-" + id).hidden, false);
    assert.equal(buttons[index].hidden, true);
  }
  assert.equal(document.activeElement, get("new-on-provider-status"));

  state.settings = {};
  state.accounts = [];
  state.phone = null;
  draw();
  assert.equal(get("new-on-digest-auto").hidden, true);
  assert.equal(buttons[3].hidden, false);
  assert.equal(buttons[3].disabled, false);
});

test("the explicit What's new folder action picks Codex and preserves the regular sheet choice", () => {
  const { window, get } = page();
  const picker = get("folder-tool");
  const sheet = get("folder-sheet");
  const opened = [];
  sheet.showModal = () => { opened.push(picker.value); };
  vm.runInNewContext(APP, window);
  window.app.state = { folderSources: ["claude-code", "codex", "gemini"], settings: {} };
  window.app.render();
  picker.value = "claude-code";
  get("new-account-prerequisite").listeners.click[0]();
  assert.equal(window.location.hash, "#settings");
  for (const listener of sheet.listeners.close) listener();
  get("add-folder").listeners.click[0]();
  assert.deepEqual(opened, ["codex", "claude-code"]);
});

test("missing tool switches sit inside a closed disclosure, with attention and configured rows still in reach", () => {
  const { window, get, document } = page();
  const disclosure = get("unavailable-sources-toggle");
  const list = get("unavailable-sources-list");
  const attributes = { "aria-expanded": "false" };
  disclosure.setAttribute = (name, value) => { attributes[name] = value; };
  list.hidden = true;
  const missing = { id: "missing", name: "Missing tool", found: false };
  const sources = [
    missing, { id: "codex", name: "Codex", found: true }, { id: "off", name: "Turned off", found: false },
    { id: "failed", name: "Problem tool", error: "Could not read." }, { id: "extra", name: "Tool with an added folder" },
  ];
  const settings = { sources: { off: false }, extraFolders: [{ id: "folder", source: "extra", path: "/fixture/extra", label: "Work" }] };
  vm.runInNewContext(APP, window);
  window.app.state = { sources, settings };
  window.app.renderSettings();
  const names = list => get(list).children.map(row => row.children[1].children[0].textContent);
  assert.match(html, /<div id="unavailable-sources" hidden>/);
  assert.match(html, /<button[^>]*id="unavailable-sources-toggle" aria-expanded="false" aria-controls="unavailable-sources-list">/);
  assert.match(html, /<ul class="list" id="unavailable-sources-list" hidden>/);
  assert.deepEqual(names("unavailable-sources-list"), ["Missing tool"]);
  assert.deepEqual(names("sources"), ["Codex", "Turned off", "Problem tool", "Tool with an added folder", "API keys through the relay"]);
  assert.equal(disclosure.textContent, "Tools not found (1)");
  assert.equal(get("unavailable-sources").hidden, false);
  assert.equal(list.hidden, true);
  const toggle = () => disclosure.listeners.click[0]({ currentTarget: disclosure });
  toggle();
  window.app.renderSettings();
  assert.equal(list.hidden, false);
  assert.equal(attributes["aria-expanded"], "true");

  toggle();
  document.activeElement = { dataset: { key: "source:missing" } };
  disclosure.focus = () => { document.activeElement = disclosure; };
  window.app.renderSettings();
  assert.equal(attributes["aria-expanded"], "false");
  assert.equal(document.activeElement, disclosure);
});

test("a working Phone view clears the network error while keeping other feedback", async () => {
  const { window, get, harbor } = page();
  window.phoneQr = phoneQr;
  const network = { name: "en0", address: "192.168.1.3", netmask: "255.255.255.0" };
  const address = JSON.stringify([network.name, network.address, network.netmask]);
  const state = { settings: {}, phoneInterfaces: [network], phone: null };
  const error = "Select an available private local network.";
  harbor.state = async () => state;
  harbor.setPhoneView = async () => { throw new Error(error); };
  vm.runInNewContext(APP, window);
  window.app.state = state;
  get("phone-interface").value = address;
  const startPhone = () => get("phone-view").listeners.change[0]({ target: { checked: true } });
  startPhone();
  await settle();
  assert.equal(get("status").textContent, error);

  const url = "http://192.168.1.3:1/?token=x";
  harbor.setPhoneView = async () => { state.phone = { address, url }; };
  startPhone();
  await settle();
  assert.equal(get("status").textContent, "");
  assert.equal(get("phone-link").textContent, url);
  assert.equal(get("phone-qr").children.length, 2);

  get("status").textContent = "Run-out warning saved.";
  window.app.renderSettings();
  assert.equal(get("status").textContent, "Run-out warning saved.");
});
