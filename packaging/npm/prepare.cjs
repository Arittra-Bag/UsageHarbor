"use strict";
const { copyFileSync, mkdirSync, existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const files = ["LICENSE", "THIRD_PARTY_NOTICES.md", "cli/usage-harbor.cjs", "desktop/query.cjs", "desktop/export.cjs", "desktop/ledger.cjs", "desktop/sources.cjs"];
const moneyPath = join(__dirname, "../../desktop/money.cjs");
// shortcut: detects current import paths, require the file after integration.
const needsMoney = [["cli/usage-harbor.cjs", "../desktop/money.cjs"], ["desktop/export.cjs", "./money.cjs"]]
  .some(([file, dependency]) => readFileSync(join(__dirname, "../..", file), "utf8").includes(dependency));
if (needsMoney && !existsSync(moneyPath)) throw new Error("Required desktop/money.cjs is missing");
for (const [source, dependency, file] of [
  ["cli/usage-harbor.cjs", "./mcp.cjs", "cli/mcp.cjs"],
  ["cli/usage-harbor.cjs", "./report-output.cjs", "cli/report-output.cjs"],
  ["desktop/ledger.cjs", "./provider-usage.cjs", "desktop/provider-usage.cjs"],
  ["desktop/ledger.cjs", "./plan-window-details.cjs", "desktop/plan-window-details.cjs"],
  ["desktop/query.cjs", "./server-report.cjs", "desktop/server-report.cjs"],
]) {
  if (readFileSync(join(__dirname, "../..", source), "utf8").includes(dependency) && !existsSync(join(__dirname, "../..", file))) throw new Error(`Required ${file} is missing`);
}
if (existsSync(join(__dirname, "../../cli/mcp.cjs")) && !existsSync(join(__dirname, "../../desktop/prices.json"))) throw new Error("Required desktop/prices.json is missing");
for (const file of ["cli/report-output.cjs", "desktop/money.cjs", "cli/mcp.cjs", "desktop/provider-usage.cjs", "desktop/plan-window-details.cjs", "desktop/prices.json", "desktop/server-report.cjs"]) {
  if (existsSync(join(__dirname, "../..", file))) files.push(file);
}
for (const file of files) {
  const dest = join(__dirname, file);
  mkdirSync(require("node:path").dirname(dest), { recursive: true });
  copyFileSync(join(__dirname, "../..", file), dest);
}
