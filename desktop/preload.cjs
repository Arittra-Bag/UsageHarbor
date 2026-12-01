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
  setStatusline: on => ipcRenderer.invoke("harbor:set-statusline", on),
  addFolder: (source, label) => ipcRenderer.invoke("harbor:add-folder", source, label),
  addHome: (tool, id) => ipcRenderer.invoke("harbor:add-home", tool, id),
  removeFolder: id => ipcRenderer.invoke("harbor:remove-folder", id),
  setThresholds: thresholds => ipcRenderer.invoke("harbor:set-thresholds", thresholds),
  openRelease: () => ipcRenderer.invoke("harbor:open-release"),
  openReleaseNotes: () => ipcRenderer.invoke("harbor:open-release-notes"),
  checkCodexNow: () => ipcRenderer.invoke("harbor:check-codex-now"),
  switchCommand: input => ipcRenderer.invoke("harbor:switch-command", input),
  copySession: input => ipcRenderer.invoke("harbor:copy-session", input),
  projectPlan: project => ipcRenderer.invoke("harbor:project-plan", project),
  onChange: listener => { ipcRenderer.on("harbor:changed", () => listener()); },
});
