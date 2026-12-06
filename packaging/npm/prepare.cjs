"use strict";
const { copyFileSync, mkdirSync, existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const files = ["LICENSE", "cli/usage-harbor.cjs", "desktop/query.cjs", "desktop/export.cjs", "desktop/ledger.cjs", "desktop/sources.cjs"];
const moneyPath = join(__dirname, "../../desktop/money.cjs");
// shortcut: detects current import paths, require the file after integration.
const needsMoney = [["cli/usage-harbor.cjs", "../desktop/money.cjs"], ["desktop/export.cjs", "./money.cjs"]]
  .some(([file, dependency]) => readFileSync(join(__dirname, "../..", file), "utf8").includes(dependency));
if (needsMoney && !existsSync(moneyPath)) throw new Error("Required desktop/money.cjs is missing");
if (existsSync(moneyPath)) files.push("desktop/money.cjs");
for (const file of files) {
  const dest = join(__dirname, file);
  mkdirSync(require("node:path").dirname(dest), { recursive: true });
  copyFileSync(join(__dirname, "../..", file), dest);
}
