"use strict";
const { copyFileSync, mkdirSync } = require("node:fs");
const { join } = require("node:path");
for (const file of ["LICENSE", "cli/usage-harbor.cjs", "desktop/query.cjs", "desktop/export.cjs", "desktop/ledger.cjs", "desktop/sources.cjs"]) {
  const dest = join(__dirname, file);
  mkdirSync(require("node:path").dirname(dest), { recursive: true });
  copyFileSync(join(__dirname, "../..", file), dest);
}
