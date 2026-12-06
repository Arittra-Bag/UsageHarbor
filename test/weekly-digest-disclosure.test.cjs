"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { openLedger } = require("../desktop/ledger.cjs");
const { weeklyDigestFilename } = require("../desktop/export.cjs");
const { finalizeWeeklyDigest } = require("../desktop/export.cjs");
const { runCli, settingsSaver } = require("./weekly-digest-test-support.cjs");

const note = "Token counts are known subtotals and may omit unreported counts.";
function fixture(t, rows) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-disclosure-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(join(dir, "usage.sqlite"));
  try {
    const last = new Date(); last.setDate(last.getDate() - (last.getDay() || 7));
    ledger.insert(rows.map(row => ({ source: "codex", at: last.toISOString(), ...row })));
  } finally { ledger.close(); }
  return dir;
}
function checkFile(text, html, input, cached, output) {
  assert.match(text, new RegExp(`Input tokens: ${input}(?:<|\\n)`));
  assert.match(text, new RegExp(`Cached tokens: ${cached}(?:<|\\n)`));
  assert.match(text, new RegExp(`Output tokens: ${output}(?:<|\\n)`));
  assert.equal(text.split(note).length - 1, 1);
  assert.doesNotMatch(text, /private|example\.test|session-secret/);
  if (html) assert.ok(text.endsWith(`<p>${note}</p></body></html>\n`));
  else assert.ok(text.endsWith(`\n\n${note}\n`));
}

test("CLI files disclose known subtotals for missing and zero counts", t => {
  const scenarios = [
    { rows: [{ input: 10, cached: 2, output: 3, knownCost: 1, model: "private@example.test", project: "/private/folder", session: "session-secret" }, { input: null, cached: null, output: null, knownCost: 2 }], totals: [10, 2, 3] },
    { rows: [{ knownCost: 2 }], totals: [0, 0, 0] },
    { rows: [{ input: 0, cached: 0, output: 0, knownCost: 0 }], totals: [0, 0, 0] },
  ];
  for (const { rows, totals } of scenarios) {
    const dir = fixture(t, rows);
    for (const html of [false, true]) {
      const run = () => runCli(dir, dir, html);
      const file = join(dir, weeklyDigestFilename(new Date(), html));
      const result = run();
      assert.equal(result.status, 0, result.stderr);
      const text = readFileSync(file, "utf8");
      checkFile(text, html, ...totals);
      assert.equal(run().status, 1);
      assert.equal(readFileSync(file, "utf8"), text);
    }
  }
});

test("HTML finalization fails closed for an unexpected document", () => {
  assert.throws(() => finalizeWeeklyDigest("<html>broken</html>", { html: true }), /Invalid digest HTML/);
  assert.throws(() => finalizeWeeklyDigest("broken</body></html>\n", { html: true }), /Invalid digest HTML/);
});

async function checkSettings(t, rows, totals) {
  let cleanup = () => {};
  t.after(() => cleanup());
  const dir = fixture(t, rows);
  const home = join(dir, "home");
  mkdirSync(home);
  const call = await settingsSaver(dir, home, fn => { cleanup = fn; });
  const file = join(dir, "saved.md");
  writeFileSync(file, "existing");
  assert.equal(await call({ canceled: true, filePath: file }), null);
  assert.equal(readFileSync(file, "utf8"), "existing");
  for (const html of [false, true]) {
    const path = join(dir, `saved.${html ? "html" : "md"}`);
    assert.equal(await call({ canceled: false, filePath: path }), path);
    const text = readFileSync(path, "utf8");
    checkFile(text, html, ...totals);
    const cost = rows.reduce((sum, row) => sum + (row.knownCost ?? 0), 0);
    assert.ok(text.includes(`Priced cost at API rates (USD): $${cost.toFixed(2)}`));
  }
  const exporter = require("../desktop/export.cjs");
  const original = exporter.weeklyDigest;
  const invalid = join(dir, "invalid.html");
  writeFileSync(invalid, "existing");
  try {
    exporter.weeklyDigest = () => "<html>broken</html>";
    await assert.rejects(call({ canceled: false, filePath: invalid }), /Invalid digest HTML/);
    assert.equal(readFileSync(invalid, "utf8"), "existing");
  } finally { exporter.weeklyDigest = original; }
  await assert.rejects(call({ canceled: false, filePath: dir }));
}

test("Settings saves mixed and zero counts in both formats", t => checkSettings(t, [
  { input: 10, cached: 2, output: 3, knownCost: 1, model: "private@example.test", project: "/private/folder", session: "session-secret" },
  { knownCost: 2 }, { input: 0, cached: 0, output: 0, knownCost: 0 },
], [10, 2, 3]));

test("Settings saves entirely missing token counts in both formats", t => checkSettings(t, [{ knownCost: 2 }], [0, 0, 0]));
