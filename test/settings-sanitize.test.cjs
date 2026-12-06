"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { page, APP } = require("./page.cjs");

function loadSettingsHarness(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harbor-settings-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const main = fs.readFileSync(path.join(__dirname, "..", "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const constants = main.slice(main.indexOf("const DEFAULTS = "), main.indexOf("\nconst background = "));
  const funcs = main.slice(main.indexOf("function readSettings()"), main.indexOf("\nfunction applyLoginItem()"));
  const context = {
    SOURCES: [["claude-code"], ["codex"]],
    join: path.join,
    readFileSync: fs.readFileSync,
    writeFileSync: fs.writeFileSync,
    renameSync: fs.renameSync,
    remote: { hostId: id => id, checkHost: h => h },
    directory: dir,
    settings: {},
  };
  vm.runInNewContext(constants + "\n" + funcs + "\nglobalThis.read = () => { settings = readSettings(); return settings; }; globalThis.save = c => saveSettings(c);", context);
  return {
    file: path.join(dir, "settings.json"),
    write: obj => fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(obj)),
    read: () => JSON.parse(JSON.stringify(context.read())),
    save: change => context.save(change),
  };
}

function drawSettingsWith(loaded) {
  const stub = page();
  const themes = ["system", "light", "dark"].map(value => ({ value, checked: false, addEventListener() {} }));
  const trayModes = ["cost", "limit", "both", "off"].map(value => ({ value, checked: false, addEventListener() {} }));
  stub.document.querySelectorAll = selector => selector === "[name=theme]" ? themes : selector === "[name=tray-title-mode]" ? trayModes : [];
  vm.runInNewContext(APP, stub.window);
  const trayTitleMode = loaded.trayTitleMode ?? (loaded.trayTitle ? "cost" : "off");
  stub.window.app.state = {
    settings: { ...loaded, trayTitleMode },
    sources: [],
    accounts: [],
    folderSources: [],
    servers: [],
    relay: {},
  };
  stub.window.app.renderSettings();
  return {
    checkedTheme: themes.find(r => r.checked)?.value ?? null,
    checkedTray: trayModes.find(r => r.checked)?.value ?? null,
    thresholdsNote: stub.get("thresholds-note").textContent,
  };
}

test("invalid saved alertThresholds, theme and trayTitleMode fall back to defaults and render Settings cleanly", t => {
  const harness = loadSettingsHarness(t);

  for (const [label, bad] of [
    ["string threshold", { alertThresholds: "80" }],
    ["mixed out-of-range threshold", { alertThresholds: [80, "x", 300] }],
    ["unsorted duplicate threshold", { alertThresholds: [95, 80, 80] }],
    ["unknown theme", { theme: "purple" }],
    ["unknown trayTitleMode", { trayTitleMode: "rainbow" }],
  ]) {
    harness.write(bad);
    const loaded = harness.read();
    assert.deepEqual(loaded.alertThresholds, [80, 95], label);
    assert.equal(loaded.theme, "system", label);
    assert.equal(loaded.trayTitleMode, null, label);

    harness.save({ openAtLogin: false });
    const persisted = JSON.parse(fs.readFileSync(harness.file, "utf8"));
    assert.deepEqual(persisted.alertThresholds, [80, 95], label);
    assert.equal(persisted.theme, "system", label);
    assert.equal(persisted.trayTitleMode, null, label);

    const rendered = drawSettingsWith(loaded);
    assert.equal(rendered.checkedTheme, "system", label);
    assert.equal(rendered.checkedTray, "cost", label);
    assert.match(rendered.thresholdsNote, /80%.*95%/, label);
  }

  harness.write({ alertThresholds: [], theme: "dark", trayTitleMode: "limit" });
  const valid = harness.read();
  assert.deepEqual(valid.alertThresholds, []);
  assert.equal(valid.theme, "dark");
  assert.equal(valid.trayTitleMode, "limit");
  const validRendered = drawSettingsWith(valid);
  assert.equal(validRendered.checkedTheme, "dark");
  assert.equal(validRendered.checkedTray, "limit");
  assert.match(validRendered.thresholdsNote, /^No (threshold )?alerts\. Pick a mark to get one\.$/);
});
