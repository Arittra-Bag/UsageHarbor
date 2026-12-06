"use strict";
process.env.TZ = "UTC";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { importClaude } = require("../desktop/importers/claude.cjs");
const { openLedger } = require("../desktop/ledger.cjs");
const query = require("../desktop/query.cjs");

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-components-"));
  let ledger;
  let db;
  t.after(() => {
    if (db) db.close();
    if (ledger) ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const folder = join(dir, ".claude", "projects", "fixture-project");
  mkdirSync(folder, { recursive: true });
  const inputs = [
    ["a-complete", { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 3 }],
    ["b-read", { cache_read_input_tokens: 7 }],
    ["c-write", { cache_creation_input_tokens: 11 }],
    ["d-reason", { output_tokens_details: { thinking_tokens: 13 } }],
    ["e-1h", { cache_creation: { ephemeral_1h_input_tokens: 17 } }],
    ["f-zero", {}],
    ["h-true-zero", { input_tokens: 0, output_tokens: 0 }],
    ["g-mixed", { input_tokens: 2, output_tokens: 3, cache_creation_input_tokens: 1 }],
    ["g-mixed", { cache_creation_input_tokens: 4, cache_creation: { ephemeral_1h_input_tokens: 9 } }],
  ];
  const lines = inputs.map(([model, usage], index) => JSON.stringify({ type: "assistant", timestamp: "2026-05-01T12:00:00.000Z",
    sessionId: `session-${index}`, message: { id: `message-${index}`, model, usage } }));
  writeFileSync(join(folder, "fixture.jsonl"), lines.join("\n") + "\n");
  ledger = openLedger(join(dir, "usage.sqlite"));
  const imported = [];
  const summary = await importClaude({ home: dir, env: {}, platform: process.platform, state: {}, commit: async batch => {
    imported.push(...batch.rows);
    ledger.commitImport(batch);
  } });
  assert.equal(summary.error, null);
  assert.equal(imported.length, inputs.length);
  ledger.close();
  ledger = null;
  db = query.open(dir);
  return { dir, db };
}
function cli(dir, ...args) {
  return spawnSync(process.execPath, [join(__dirname, "../cli/usage-harbor.cjs"), ...args], {
    encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, TZ: "UTC", NODE_NO_WARNINGS: "1" },
  });
}
test("imported component-only records retain evidence without inventing totals", async t => {
  const { db } = await fixture(t);
  const rows = query.daily(db, { tool: "claude-code", since: "2026-05-01", until: "2026-05-01" });
  assert.equal(rows.length, 7);
  const byModel = model => rows.find(row => row.model === model);
  const read = byModel("b-read");
  assert.deepEqual([read.input, read.cached, read.output, read.missingInput, read.missingOutput], [0, 7, 0, 1, 1]);
  const write = byModel("c-write");
  assert.deepEqual([write.input, write.cacheWrite, write.missingInput, write.missingOutput], [0, 11, 1, 1]);
  const reasoning = byModel("d-reason");
  assert.deepEqual([reasoning.output, reasoning.reasoning, reasoning.missingOutput], [0, 13, 1]);
  const hourly = byModel("e-1h");
  assert.deepEqual([hourly.input, hourly.cacheWrite1h, hourly.missingInput], [0, 17, 1]);
  assert.equal(Object.hasOwn(hourly, "cacheWrite"), false);
  const complete = byModel("a-complete");
  assert.deepEqual([complete.input, complete.cached, complete.output, complete.cacheWrite], [15, 2, 5, 3]);
  assert.equal(Object.hasOwn(complete, "missingInput"), false);
  const mixed = byModel("g-mixed");
  assert.deepEqual([mixed.input, mixed.output, mixed.cacheWrite, mixed.cacheWrite1h, mixed.missingInput, mixed.missingOutput], [3, 3, 5, 9, 1, 1]);
  assert.equal(byModel("f-zero"), undefined);
  const zero = byModel("h-true-zero");
  assert.deepEqual([zero.input, zero.cached, zero.output], [0, 0, 0]);
  for (const field of ["missingInput", "missingOutput", "cacheWrite", "cacheWrite1h", "reasoning"]) assert.equal(Object.hasOwn(zero, field), false);
  assert.deepEqual([read.cost, read.unpriced, read.partial], [null, 1, false]);
  assert.deepEqual(query.daily(db, { tool: "codex" }), []);
  assert.deepEqual(query.daily(db, { since: "2026-05-02" }), []);
  assert.equal(query.sessions(db, { tool: "claude-code" }).length, 8);
});
test("monthly and CLI retain component subtotals and missing markers", async t => {
  const { dir, db } = await fixture(t);
  const [month] = query.monthly(db, { tool: "claude-code" });
  assert.deepEqual([month.tokens, month.cacheWrite, month.cacheWrite1h, month.reasoning, month.missingInput, month.missingOutput], [26, 19, 26, 13, 5, 5]);
  for (const command of ["daily", "monthly"]) {
    const json = cli(dir, command, "--json", "--tool", "claude-code");
    assert.equal(json.status, 0, json.stderr);
    const rows = JSON.parse(json.stdout);
    assert.ok(rows.some(row => row.cacheWrite1h > 0));
    assert.ok(rows.some(row => row.reasoning > 0));
    const table = cli(dir, command, "--tool", "claude-code");
    assert.equal(table.status, 0, table.stderr);
    const [header] = table.stdout.split("\n");
    for (const field of ["missingInput", "missingOutput", "cacheWrite", "cacheWrite1h", "reasoning"]) assert.ok(header.includes(field));
    const line = table.stdout.split("\n").find(value => value.includes(command === "daily" ? "e-1h" : "claude-code"));
    assert.equal(line.slice(header.indexOf("cacheWrite1h"), header.indexOf("cacheWrite1h") + "cacheWrite1h".length).trim(), command === "daily" ? "17" : "26");
  }
});
