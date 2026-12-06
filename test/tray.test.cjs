"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

// The menu bar menu is built from Electron classes, which plain Node does not have. Stand-ins record what the menu
// would show, so its wording is checked on every platform CI runs.
function loadTray() {
  const menus = [];
  const titles = [];
  const electron = {
    Tray: class {
      setToolTip() {}
      on() {}
      setContextMenu(items) { menus.push(items); }
      setTitle(text) { titles.push(text); }
      destroy() {}
    },
    Menu: { buildFromTemplate: items => items },
    nativeImage: { createFromPath: () => ({ resize: () => ({}) }), createFromBitmap: () => ({ setTemplateImage() {} }) },
  };
  const id = require.resolve("electron");
  const saved = require.cache[id];
  const stub = new Module(id);
  Object.assign(stub, { filename: id, loaded: true, exports: electron });
  require.cache[id] = stub;
  delete require.cache[require.resolve("../desktop/tray.cjs")];
  try {
    return { createTray: require("../desktop/tray.cjs").createTray, menus, titles };
  } finally {
    if (saved) require.cache[id] = saved;
    else delete require.cache[id];
  }
}

const actions = { open() {}, toggleRelay() {}, importNow() {}, quit() {} };
const soon = () => new Date(Date.now() + 3600000).toISOString();
const shown = menu => menu.map(item => item.label ?? item.type);
const byLabel = menu => Object.fromEntries(menu.filter(item => item.label).map(item => [item.label, item]));

test("the menu bar menu names each kind of limit the way the window does", () => {
  const { createTray, menus } = loadTray();
  const tray = createTray(actions);
  tray.update({
    today: 12.5, showTitle: true, relay: { running: true, paused: false },
    tools: [{ name: "Claude Code", cost: 10 }, { name: "Codex", cost: 0 }],
    limits: {
      claude: { kind: "estimate", name: "5 hour", usedPercent: null, cost: 3.25, end: soon(), windows: [] },
      codex: { kind: "actual", name: "weekly", usedPercent: 0, resetsAt: soon(), runOutAt: null, windows: [{ name: "weekly", usedPercent: 0 }] },
      copilot: { kind: "actual", name: "premium requests", usedPercent: null, resetsAt: soon(),
        windows: [{ name: "premium requests", usedPercent: null, unlimited: false }] },
    },
  });
  const menu = menus.at(-1);
  // A tool with no spend today stays out, and a real 0% is still a percentage.
  assert.deepEqual(shown(menu), ["Today $12.50", "Claude Code   $10.00", "separator", "Claude window: $3.25 so far",
    "Codex weekly limit: 0% used", "Copilot AI credits limit: usage not known", "separator", "Relay on",
    "Open Usage Harbor", "Read logs now", "separator", "Quit Usage Harbor"]);
  const items = byLabel(menu);
  assert.match(items["Claude window: $3.25 so far"].sublabel, /^Ends .+, estimated$/);
  assert.match(items["Codex weekly limit: 0% used"].sublabel, /^Resets /);
  assert.match(items["Copilot AI credits limit: usage not known"].sublabel, /^Resets /);
  assert.equal(items["Relay on"].checked, true);
});

test("an unlimited plan reads as unlimited, a run-out time comes before the reset, and a busy relay port is said plainly", () => {
  const { createTray, menus } = loadTray();
  const tray = createTray(actions);
  tray.update({
    today: 0, showTitle: false, relay: { running: false }, tools: [],
    limits: {
      claude: null,
      codex: { kind: "actual", name: "5 hour", usedPercent: 81.6, resetsAt: soon(), runOutAt: soon(), windows: [{ name: "5 hour", usedPercent: 81.6 }] },
      copilot: { kind: "actual", name: "premium requests", usedPercent: 0, resetsAt: soon(),
        windows: [{ name: "premium requests", usedPercent: 0, unlimited: true }] },
    },
  });
  const items = byLabel(menus.at(-1));
  assert.match(items["Codex 5 hour limit: 82% used"].sublabel, /^Runs out .+ at this pace$/);
  assert.match(items["Copilot AI credits limit: unlimited"].sublabel, /^Resets /);
  assert.equal(items["Relay off: its port is busy"].enabled, false);
  // With no limits at all the menu has no empty limits block.
  tray.update({ today: 0, showTitle: false, relay: { running: true, paused: true }, tools: [], limits: {} });
  assert.deepEqual(shown(menus.at(-1)), ["Today $0.00", "separator", "Relay on", "Open Usage Harbor", "Read logs now", "separator", "Quit Usage Harbor"]);
  assert.equal(byLabel(menus.at(-1))["Relay on"].checked, false);
});

test("a newer release leads the menu with a download item until it is installed", () => {
  const { createTray, menus } = loadTray();
  let opened = 0;
  const tray = createTray({ ...actions, openUpdate: () => { opened++; } });
  const state = { today: 0, tools: [], limits: {}, relay: { running: true, paused: false }, showTitle: false };
  tray.update({ ...state, update: "2.0.1" });
  const menu = menus.at(-1);
  assert.deepEqual(shown(menu).slice(0, 2), ["Download Usage Harbor 2.0.1", "separator"]);
  menu[0].click();
  assert.equal(opened, 1);
  // A copy that can replace itself names Update and restart, and the same action runs it.
  tray.update({ ...state, update: "2.0.1", restart: true });
  assert.deepEqual(shown(menus.at(-1)).slice(0, 2), ["Update to 2.0.1 and restart", "separator"]);
  menus.at(-1)[0].click();
  assert.equal(opened, 2);
  tray.update({ ...state, update: null });
  assert.ok(!shown(menus.at(-1)).some(label => /^(Download|Update to)/.test(String(label))));
});

test("menu bar title modes support cost, limit, both, and off, and Check for updates runs when wired", () => {
  const { createTray, menus, titles } = loadTray();
  let checks = 0;
  const tray = createTray({ ...actions, checkUpdates: () => { checks++; } });
  const base = {
    today: 12.5,
    tools: [],
    relay: { running: true, paused: false },
    limits: {
      claude: { kind: "actual", name: "5 hour", usedPercent: 86.2, resetsAt: soon(), windows: [{ name: "5 hour", usedPercent: 86.2 }] },
      codex: { kind: "actual", name: "weekly", usedPercent: 13, resetsAt: soon(), windows: [{ name: "weekly", usedPercent: 13 }] },
    },
  };
  tray.update({ ...base, titleMode: "cost" });
  tray.update({ ...base, titleMode: "limit" });
  tray.update({ ...base, titleMode: "both" });
  tray.update({ ...base, titleMode: "off" });
  tray.update({ ...base, limits: {}, titleMode: "both" });
  if (process.platform === "darwin") {
    assert.deepEqual(titles, ["$12.50", "86%", "$12.50 · 86%", "", "$12.50"]);
  }
  const checkItem = menus.at(-1).find(item => item.label === "Check for updates...");
  assert.ok(checkItem);
  checkItem.click();
  assert.equal(checks, 1);
});

test("Scoop update item opens its instructions", () => {
  const { createTray, menus } = loadTray();
  let opened = 0;
  const tray = createTray({ ...actions, openUpdate: () => { opened++; } });
  tray.update({ today: 0, tools: [], limits: {}, relay: { running: false }, update: "2.0.1", scoop: true, scoopCommand: "scoop update fixture" });
  assert.equal(menus.at(-1)[0].label, "Update with scoop update fixture");
  menus.at(-1)[0].click();
  assert.equal(opened, 1);
});
