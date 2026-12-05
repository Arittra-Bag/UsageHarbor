"use strict";
const vscode = require("vscode");
const { execFile } = require("node:child_process");
const { parseLimits, formatLimits } = require("./limits.cjs");

function activate(context) {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right);
  let running = false, disposed = false;
  function refresh() {
    if (running || disposed) return;
    running = true;
    execFile("usage-harbor", ["limits", "--json"], { timeout: 30000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      running = false;
      if (disposed) return;
      try {
        if (error) throw error;
        Object.assign(item, formatLimits(parseLimits(stdout)));
      } catch {
        item.text = "Usage: unavailable";
        item.tooltip = "Could not read limits. Check that the Usage Harbor CLI is installed and accessible.";
      }
    });
  }
  item.text = "Usage: loading";
  item.show();
  refresh();
  const timer = setInterval(refresh, 3 * 60 * 1000);
  context.subscriptions.push(item, { dispose() { disposed = true; clearInterval(timer); } });
}
module.exports = { activate };
