"use strict";
const { execFile } = require("node:child_process");
const { parseLimits, formatLimits } = require("./limits.cjs");

function start(context, vscode, run = execFile, platform = process.platform, timers = globalThis) {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right);
  let running = false, disposed = false, child;
  function refresh() {
    if (running || disposed) return;
    running = true;
    const command = platform === "win32" ? "cmd.exe" : "usage-harbor";
    const args = platform === "win32" ? ["/d", "/s", "/c", "usage-harbor limits --json"] : ["limits", "--json"];
    child = run(command, args, { timeout: 30000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      running = false;
      child = undefined;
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
  const timer = timers.setInterval(refresh, 3 * 60 * 1000);
  context.subscriptions.push(item, { dispose() { disposed = true; timers.clearInterval(timer); child?.kill(); child = undefined; } });
}
function activate(context) { start(context, require("vscode")); }
module.exports = { activate, start };
