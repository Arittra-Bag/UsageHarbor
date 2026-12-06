"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { openLedger } = require("../desktop/ledger.cjs");
const { weeklyDigestFilename } = require("../desktop/export.cjs");
const { runCli, settingsSaver } = require("./weekly-digest-test-support.cjs");

test("saved digests account for component-only records without identifiers", async t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-components-"));
  const home = join(dir, "home");
  mkdirSync(home);
  const ledger = openLedger(join(dir, "usage.sqlite"));
  try {
    const last = new Date(); last.setDate(last.getDate() - (last.getDay() || 7));
    const base = { source: "codex", at: last.toISOString(), model: "private@example.test", project: "/private/folder", session: "session-secret" };
    ledger.insert([{ ...base, cached: 17 }, { ...base, cacheWrite: 19 }, { ...base, cacheWrite1h: 23 }, { ...base, reasoning: 29 }]);
  } finally { ledger.close(); }
  let cleanup = () => {};
  t.after(() => { cleanup(); rmSync(dir, { recursive: true, force: true }); });
  const check = (text, html) => {
    assert.match(text, /Cached tokens: 17(?:<|\n)/);
    assert.match(text, /Unpriced calls: 4(?:<|\n)/);
    assert.match(text, /Token counts are known subtotals and may omit unreported counts\./);
    assert.doesNotMatch(text, /private|example\.test|session-secret/);
    if (html) assert.match(text, /<p>Token counts are known subtotals and may omit unreported counts\.<\/p><\/body><\/html>\n$/);
  };
  for (const html of [false, true]) {
    const result = runCli(dir, home, html);
    assert.equal(result.status, 0, result.stderr);
    check(readFileSync(join(dir, weeklyDigestFilename(new Date(), html)), "utf8"), html);
  }
  const call = await settingsSaver(dir, home, fn => { cleanup = fn; });
  for (const html of [false, true]) {
    const file = join(dir, `settings-digest.${html ? "html" : "md"}`);
    const result = await call({ canceled: false, filePath: file });
    assert.equal(result, file);
    check(readFileSync(file, "utf8"), html);
  }
});
