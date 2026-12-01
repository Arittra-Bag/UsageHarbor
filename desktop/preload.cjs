"use strict";
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("harbor", {
  state: range => ipcRenderer.invoke("harbor:state", range),
  setCap: (client, dollarsOrNull) => ipcRenderer.invoke("harbor:set-cap", client, dollarsOrNull),
  setPlan: (provider, monthlyOrNull) => ipcRenderer.invoke("harbor:set-plan", provider, monthlyOrNull),
  savePrice: (model, input, cached, output) => ipcRenderer.invoke("harbor:save-price", model, input, cached, output),
  setSetting: (name, value) => ipcRenderer.invoke("harbor:set-setting", name, value),
  saveAdminKey: value => ipcRenderer.invoke("harbor:save-admin-key", value),
  readReport: projectId => ipcRenderer.invoke("harbor:read-report", projectId),
  importNow: () => ipcRenderer.invoke("harbor:import-now"),
  updatePrices: () => ipcRenderer.invoke("harbor:update-prices"),
  finishOnboarding: () => ipcRenderer.invoke("harbor:finish-onboarding"),
  exportCsv: () => ipcRenderer.invoke("harbor:export-csv"),
  showDataFolder: () => ipcRenderer.invoke("harbor:show-data-folder"),
  onChange: listener => { ipcRenderer.on("harbor:changed", () => listener()); },
});
