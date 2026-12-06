"use strict";
const { copyFileSync, mkdirSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const files = ["LICENSE", "cli/usage-harbor.cjs", "desktop/query.cjs", "desktop/export.cjs", "desktop/ledger.cjs", "desktop/sources.cjs"];
// shortcut: formatter is absent on this branch, require it after integration.
if (existsSync(join(__dirname, "../../desktop/money.cjs"))) files.push("desktop/money.cjs");
for (const file of files) {
  const dest = join(__dirname, file);
  mkdirSync(require("node:path").dirname(dest), { recursive: true });
  copyFileSync(join(__dirname, "../..", file), dest);
}
