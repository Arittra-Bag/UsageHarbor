"use strict";
const { test } = require("node:test");
const { mkdtempSync, mkdirSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { settingsSaver } = require("./weekly-digest-test-support.cjs");

test("a change notice still waiting at quit never reads the closed ledger", async t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-quit-notice-"));
  const home = join(dir, "home");
  mkdirSync(home);
  let cleanup = () => {};
  t.after(() => { cleanup(); rmSync(dir, { recursive: true, force: true }); });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const call = await settingsSaver(dir, home, fn => { cleanup = fn; });
  // The import ends with a change notice, which refreshes the summary from the ledger a few seconds later.
  await call.importNow();
  cleanup();
  cleanup = () => {};
  // The notice comes due after will-quit closed the ledger. It threw "database is not open" before the fix.
  t.mock.timers.tick(60000);
});
