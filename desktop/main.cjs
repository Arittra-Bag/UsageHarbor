"use strict";
const { join } = require("node:path");
const { chmodSync, mkdirSync } = require("node:fs");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow, Menu, Notification, ipcMain, safeStorage, dialog } = require("electron");
const { openLedger } = require("./ledger.cjs");
const { openVault } = require("./vault.cjs");
const { startRelay } = require("./relay.cjs");
const { readOpenAIReport } = require("./report.cjs");

const index = join(__dirname, "index.html");
const localPage = pathToFileURL(index).href;
let window;
let relay;
let ledger;
let reportRequest;
let notice;
let ledgerIssue;
const capped = new Set();
const money = value => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value);

function notify() {
  notice ??= setTimeout(() => {
    notice = null;
    if (window && !window.isDestroyed()) window.webContents.send("harbor:changed");
  }, 1000).unref();
}

function windowOpen() {
  window = new BrowserWindow({
    width: 1140, height: 810, minWidth: 410, minHeight: 530, backgroundColor: "#f3f4f1",
    ...(process.platform === "linux" && { icon: join(__dirname, "usage-harbor.png") }),
    webPreferences: {
      preload: join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true,
      nodeIntegration: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  window.loadFile(index);
}

function handler(name, fn) {
  ipcMain.handle("harbor:" + name, async (event, ...args) => {
    if (!window || event.sender !== window.webContents || event.senderFrame?.url !== localPage
        || event.senderFrame.parent) throw new Error("Invalid desktop caller.");
    return fn(...args);
  });
}

async function initialize() {
  const directory = app.getPath("userData");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(directory, 0o700);
  ledger = openLedger(join(directory, "usage.sqlite"));
  const vault = openVault(join(directory, "credentials.json"), safeStorage);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
    { role: "editMenu" }, { role: "windowMenu" },
  ]));
  relay = await startRelay({
    port: 8766,
    getKey: () => vault.get("project"),
    getClientToken: token => ledger.lookupClient(token),
    onRecord: record => { ledger.record(record); notify(); },
    allow: client => {
      const budget = ledger.budget(client);
      if (!budget || budget.spent < budget.cap) { capped.delete(client); return null; }
      const message = `Usage Harbor stopped "${client}": ${money(budget.spent)} of its ${money(budget.cap)} daily cap was spent in the last 24 hours. Raise the cap in Usage Harbor or wait for older calls to age out.`;
      // Notify once per breach, not on every refused retry.
      if (!capped.has(client)) {
        capped.add(client);
        if (Notification.isSupported()) new Notification({ title: `Usage Harbor stopped ${client}`, body: message }).show();
        notify();
      }
      return message;
    },
  });
  relay.on("recordError", () => {
    ledgerIssue = "The app could not save recent usage. Check free disk space and permissions.";
    notify();
  });
  handler("state", () => ({
    ...ledger.report(), ledgerIssue, credentials: vault.status(), vaultAvailable: vault.ready(),
    endpoint: "http://127.0.0.1:" + relay.address().port + "/v1",
  }));
  handler("save-key", (slot, value) => {
    if (slot === "admin" && reportRequest) throw new Error("Wait for the current report to finish.");
    vault.save(slot, value);
    if (slot === "admin") ledger.clearReport();
  });
  handler("add-client", name => ledger.addClient(name));
  handler("remove-client", id => ledger.removeClient(id));
  handler("set-cap", (id, value) => { ledger.setCap(id, value); notify(); });
  handler("save-price", (model, input, cached, output) => { ledger.savePrice(model, input, cached, output); notify(); });
  handler("read-report", project => {
    if (!reportRequest) {
      reportRequest = readOpenAIReport({ key: vault.get("admin"), project }).then(report => {
        ledger.saveReport({ ...report, project: project || null });
      }).finally(() => { reportRequest = null; });
    }
    return reportRequest;
  });
  windowOpen();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.whenReady().then(initialize).catch(error => {
    dialog.showErrorBox("Usage Harbor could not start", error.code === "EADDRINUSE"
      ? "Local port 8766 is in use. Close the other listener and relaunch."
      : "Check access to the app data folder and relaunch.");
    app.quit();
  });
  app.on("window-all-closed", () => app.quit());
  app.on("will-quit", () => {
    relay?.close();
    relay?.closeAllConnections();
  });
}
