"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { importCodex } = require("../desktop/importers/codex.cjs");
const { logAdvice } = require("../desktop/advice.cjs");

test("checkpoint deltas spanning responses do not become per-call findings", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "harbor-advice-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, "sessions");
  fs.mkdirSync(dir);
  const at = "2026-01-20T12:00:00.000Z";
  const usage = (input, cached, output) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output });
  const checkpoint = (total, last) => ({ timestamp: at, type: "event_msg", payload: { type: "token_count",
    info: { total_token_usage: total, last_token_usage: last } } });
  const lines = [
    { timestamp: at, type: "session_meta", payload: { id: "fixture-session" } },
    { timestamp: at, type: "turn_context", payload: { model: "heavy" } },
    checkpoint(usage(2000, 200, 10), usage(2000, 200, 10)),
    checkpoint(usage(6000, 600, 30), usage(2000, 200, 10)),
  ];
  fs.writeFileSync(path.join(dir, "fixture.jsonl"), lines.map(line => JSON.stringify(line)).join("\n") + "\n");
  const rows = [];
  await importCodex({ home, env: { CODEX_HOME: home }, state: {}, commit: async batch => rows.push(...batch.rows) });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row.output), [10, 20]);
  assert.deepEqual(logAdvice(rows, { heavy: { input: 5, output: 20 } }, Date.parse(at)), []);
});

test("unknown and partial prices remain distinguishable", () => {
  const row = { source: "claude-code", model: "heavy", session: "fixture", at: "2026-01-20T12:00:00Z", input: 2000, cached: 200, output: 50 };
  const prices = { heavy: { input: 5, output: 20 } };
  const now = Date.parse(row.at);
  const [unknown] = logAdvice([{ ...row, cost: null }], prices, now);
  assert.equal(unknown.cost, null);
  assert.equal(unknown.unpriced, true);
  const [partial] = logAdvice([{ ...row, cost: null }, { ...row, cost: 0.2 }], prices, now);
  assert.equal(partial.cost, 0.2);
  assert.equal(partial.unpriced, true);
});
