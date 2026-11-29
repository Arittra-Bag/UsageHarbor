"use strict";
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("harbor", {
  state: () => ipcRenderer.invoke("harbor:state"),
  saveKey: (slot, value) => ipcRenderer.invoke("harbor:save-key", slot, value),
  addClient: name => ipcRenderer.invoke("harbor:add-client", name),
  removeClient: id => ipcRenderer.invoke("harbor:remove-client", id),
  readReport: project => ipcRenderer.invoke("harbor:read-report", project),
  onChange: listener => { ipcRenderer.on("harbor:changed", () => listener()); },
});
