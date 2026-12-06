"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile, execFileSync } = require("node:child_process");
const { parseLimits, formatLimits } = require("./limits.cjs");

function findCli({ configured = "", env = process.env, platform = process.platform, home = env.HOME || env.USERPROFILE || os.homedir(), npmPrefix, brewDirs = ["/opt/homebrew/bin", "/usr/local/bin"] } = {}) {
  const paths = platform === "win32" ? path.win32 : path.posix;
  const names = platform === "win32" ? ["usage-harbor.cmd", "usage-harbor.exe"] : ["usage-harbor"];
  function executable(file) {
    try { fs.accessSync(file, platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; }
  }
  function inDirs(dirs) {
    for (const dir of dirs.filter(Boolean)) for (const name of names) {
      const file = paths.join(dir, name);
      if (executable(file)) return file;
    }
    return null;
  }
  if (typeof configured === "string" && configured.trim()) return executable(configured.trim()) ? configured.trim() : null;
  const fromPath = inDirs((env.PATH || env.Path || "").split(platform === "win32" ? ";" : ":"));
  if (fromPath) return fromPath;
  let prefix;
  try {
    prefix = npmPrefix ? npmPrefix() : platform === "win32"
      ? execFileSync("cmd.exe", ["/d", "/s", "/c", "npm config get prefix"], { encoding: "utf8", timeout: 3000, env, windowsHide: true }).trim()
      : execFileSync("npm", ["config", "get", "prefix"], { encoding: "utf8", timeout: 3000, env }).trim();
  } catch { prefix = ""; }
  return inDirs([prefix && (platform === "win32" ? prefix : paths.join(prefix, "bin")), paths.join(env.SCOOP || paths.join(home, "scoop"), "shims"), ...brewDirs, paths.join(home, ".local", "bin")]);
}

function start(context, vscode, run = execFile, platform = process.platform, timers = globalThis, discover = findCli) {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right);
  let running = false, disposed = false, child, timer, generation = 0;
  function missingCli() {
    item.text = "Usage: CLI unavailable";
    item.tooltip = "Set CLI path in Usage Harbor settings.";
    item.command = "usageHarbor.setCliPath";
  }
  function refresh() {
    if (running || disposed) return;
    const config = vscode.workspace.getConfiguration("usageHarbor");
    const cli = discover({ configured: config.get("cliPath"), platform });
    if (!cli || (platform === "win32" && /["%!\r\n&|<>^]/.test(cli))) {
      missingCli();
      return;
    }
    item.command = undefined;
    running = true;
    const current = generation;
    const windowsScript = platform === "win32" && /\.(cmd|bat)$/i.test(cli);
    const command = windowsScript ? "cmd.exe" : cli;
    const args = windowsScript ? ["/d", "/s", "/c", `""${cli}" limits --json"`] : ["limits", "--json"];
    child = run(command, args, { timeout: 30000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (disposed || current !== generation) return;
      running = false;
      child = undefined;
      if (error?.code === "ENOENT") { missingCli(); return; }
      try {
        if (error) throw error;
        Object.assign(item, formatLimits(parseLimits(stdout)));
      } catch {
        item.text = "Usage: unavailable";
        item.tooltip = "Could not read limits. Check that the Usage Harbor CLI is working.";
      }
    });
  }
  function configure() {
    generation++;
    child?.kill();
    child = undefined;
    running = false;
    if (timer !== undefined) timers.clearInterval(timer);
    const value = vscode.workspace.getConfiguration("usageHarbor").get("refresh");
    const minutes = [1, 3, 5, 15].includes(value) ? value : 3;
    refresh();
    timer = timers.setInterval(refresh, minutes * 60000);
  }
  item.text = "Usage: loading";
  item.accessibilityInformation = { name: "Usage Harbor limits" };
  item.show();
  context.subscriptions.push(item, { dispose() { disposed = true; generation++; timers.clearInterval(timer); child?.kill(); child = undefined; } },
    vscode.commands.registerCommand("usageHarbor.setCliPath", () => vscode.commands.executeCommand("workbench.action.openSettings", "usageHarbor.cliPath")),
    vscode.workspace.onDidChangeConfiguration((event) => { if (event.affectsConfiguration("usageHarbor")) configure(); }));
  configure();
}
function activate(context) { start(context, require("vscode")); }
module.exports = { activate, start, findCli };
