"use strict";
const { join } = require("node:path");
const { Tray, Menu, nativeImage } = require("electron");
const { limitName } = require("./alerts.cjs");

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = value => dollars.format(value || 0);
const time = new Intl.DateTimeFormat(undefined, { weekday: "long", hour: "2-digit", minute: "2-digit" });
const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

// The app mark, three rising bars, as a template image so macOS tints it for light and dark menu bars.
function templateImage() {
  const size = 32;
  const pixels = Buffer.alloc(size * size * 4);
  for (const [left, height] of [[4, 10], [13, 16], [22, 24]]) {
    for (let y = 28 - height; y < 28; y++) {
      for (let x = left; x < left + 6; x++) pixels.writeUInt32LE(0xff000000, (y * size + x) * 4);
    }
  }
  const image = nativeImage.createFromBitmap(pixels, { width: size, height: size, scaleFactor: 2 });
  image.setTemplateImage(true);
  return image;
}

function peakLimit(limits) {
  let peak = null;
  for (const source of ["claude", "codex", "copilot"]) {
    const limit = limits?.[source];
    if (!limit || limit.kind === "estimate") continue;
    const unlimited = limit.windows?.some(window => window.name === limit.name && window.unlimited);
    if (!unlimited && typeof limit.usedPercent === "number" && Number.isFinite(limit.usedPercent)) {
      if (peak === null || limit.usedPercent > peak) peak = limit.usedPercent;
    }
  }
  return peak;
}

function menuBarTitle({ today, limits, showTitle, titleMode }) {
  const mode = titleMode ?? (showTitle ? "cost" : "off");
  if (mode === "off") return "";
  const peak = peakLimit(limits);
  if (mode === "limit") return peak != null ? `${Math.round(peak)}%` : "";
  if (mode === "both") return peak != null ? `${money(today)} · ${Math.round(peak)}%` : money(today);
  return money(today);
}

function createTray({ open, openUpdate, toggleRelay, importNow, checkUpdates, quit }) {
  const mac = process.platform === "darwin";
  const tray = new Tray(mac ? templateImage()
    : nativeImage.createFromPath(join(__dirname, "usage-harbor.png")).resize({ width: 16, height: 16 }));
  tray.setToolTip("Usage Harbor");
  // macOS opens the menu on click. Elsewhere a click opens the window and a right click shows the menu.
  if (!mac) tray.on("click", open);
  return {
    update({ today, tools, limits, update, restart, scoop, relay, showTitle, titleMode }) {
      let updateLabel = restart ? `Update to ${update} and restart` : `Download Usage Harbor ${update}`;
      if (scoop) updateLabel = "Update with scoop update usage-harbor";
      const items = [
        // A newer release leads the menu until it is installed.
        ...(update ? [{ label: updateLabel, click: openUpdate }, { type: "separator" }] : []),
        { label: `Today ${money(today)}`, enabled: false },
        ...tools.filter(tool => tool.cost > 0).map(tool => ({ label: `${tool.name}   ${money(tool.cost)}`, enabled: false })),
        { type: "separator" },
      ];
      let anyLimit = false;
      for (const [source, label] of [["claude", "Claude"], ["codex", "Codex"], ["copilot", "Copilot"]]) {
        const limit = limits?.[source];
        if (!limit) continue;
        anyLimit = true;
        const unlimited = limit.windows?.some(window => window.name === limit.name && window.unlimited);
        if (limit.kind === "estimate") {
          items.push({ label: `${label} window: ${money(limit.cost)} so far`, enabled: false,
            sublabel: limit.end ? `Ends ${clock.format(new Date(limit.end))}, estimated` : undefined });
        } else if (unlimited || limit.usedPercent == null) {
          // An unlimited plan or a real reading without a percent: say which, with its real reset time, as the window does.
          items.push({ label: `${label} ${limitName(limit.name)} limit: ${unlimited ? "unlimited" : "usage not known"}`, enabled: false,
            sublabel: limit.resetsAt ? `Resets ${time.format(new Date(limit.resetsAt))}` : undefined });
        } else {
          items.push({ label: `${label} ${limitName(limit.name)} limit: ${Math.round(limit.usedPercent)}% used`, enabled: false,
            sublabel: limit.runOutAt ? `Runs out ${time.format(new Date(limit.runOutAt))} at this pace`
              : limit.resetsAt ? `Resets ${time.format(new Date(limit.resetsAt))}` : undefined });
        }
      }
      if (anyLimit) items.push({ type: "separator" });
      items.push(relay.running
        ? { label: "Relay on", type: "checkbox", checked: !relay.paused, click: toggleRelay }
        : { label: "Relay off: its port is busy", enabled: false });
      items.push(
        { label: "Open Usage Harbor", accelerator: "CommandOrControl+O", click: open },
        { label: "Read logs now", click: importNow },
        ...(checkUpdates ? [{ label: "Check for updates...", click: checkUpdates }] : []),
        { type: "separator" },
        { label: "Quit Usage Harbor", accelerator: "CommandOrControl+Q", click: quit },
      );
      tray.setContextMenu(Menu.buildFromTemplate(items));
      tray.setToolTip(`Usage Harbor · today ${money(today)}`);
      if (mac) tray.setTitle(menuBarTitle({ today, limits, showTitle, titleMode }), { fontType: "monospacedDigit" });
    },
    destroy() { tray.destroy(); },
  };
}

module.exports = { createTray, menuBarTitle };
