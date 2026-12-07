"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const { openLedger } = require("../desktop/ledger.cjs");
const { WINDOWS, sessionsWithContext } = require("../desktop/context-fill.cjs");
const { NOTES, ROLES } = require("../desktop/roles.cjs");
const { importClaude } = require("../desktop/importers/claude.cjs");
const { importCodex } = require("../desktop/importers/codex.cjs");
const { importCopilot } = require("../desktop/importers/copilot.cjs");

test("the context table covers exactly the eight model windows in the roles notes", () => {
  const labels = {
    "claude-code": { "claude-haiku-5-5": "1M", "claude-sonnet-5-5": "1M", "claude-opus-5-5": "1M" },
    codex: { "gpt-6.2-sol": "500K", "gpt-6.2-astra": "272K" },
    copilot: { "gpt-6-luna": "1M", "claude-opus-5.5": "1M", "claude-sonnet-5.5": "1M" },
  };
  const pairs = Object.entries(labels).flatMap(([tool, models]) => Object.keys(models).map(model => [tool, model]));
  assert.deepEqual(WINDOWS.map(({ tool, model }) => [tool, model]), pairs);
  for (const { tool, model, tokens, source, checked } of WINDOWS) {
    const notes = NOTES[tool].find(note => note.source === source && note.checked === checked);
    const role = ROLES.find(row => row.tool === tool && row.id === model);
    const label = labels[tool][model];
    assert.ok(notes.text.includes(role.name));
    assert.ok(notes.text.includes(label + " token window") || notes.text.includes(role.name + " with " + label));
    // Codex's note also mentions a 1M opt-in. Verify each model against its own default in the sentence.
    if (tool === "codex") assert.ok(notes.text.includes(role.name + " with " + label)
      || notes.text.includes(role.name + " with a " + label));
    assert.equal(tokens, Number.parseInt(label, 10) * (label.endsWith("M") ? 1_000_000 : 1_000));
  }
});

const at = minute => new Date(Date.UTC(2026, 11, 5, 12, minute)).toISOString();
const options = { now: new Date(at(10)), days: 1, timeZone: "UTC" };

function setup(t) {
  const ledger = openLedger(":memory:");
  t.after(() => ledger.close());
  return ledger;
}

test("session context uses the latest classified main call, including after a model switch", t => {
  const ledger = setup(t);
  const row = (session, minute, fields) => ({
    session, at: at(minute), source: "codex", agent: "main", model: "gpt-6.2-sol", input: 125_000, knownCost: 1, ...fields,
  });
  ledger.commitImport({ rows: [
    row("shared", 1, { knownCost: 10 }),
    row("shared", 2, { model: "gpt-6.2-astra", input: 272_000 }),
    row("shared", 2, { model: "gpt-6.2-astra", input: 136_000, cached: 60_000, cacheWrite: 20_000, output: 60_000 }),
    row("shared", 3, { agent: "subagent", input: 500_000 }),
    row("shared", 4, { agent: null, input: 500_000 }),
    row("shared", 5, { granularity: "session", input: 500_000 }),
    row("shared", 11, { input: 500_000 }),
    row("shared", 1, { source: "claude-code", model: "claude-opus-5-5", input: 1_100_000 }),
    row("changed", 1, {}),
    row("changed", 2, { model: "gpt-6-luna" }),
    row("missing", 1, {}),
    row("missing", 2, { input: null, cached: 1000 }),
    row("zero", 1, { input: 0 }),
    row("older-main", 1, { agent: "subagent" }),
    row("older-main", 1, { at: "2026-12-04T12:00:00.000Z", input: 250_000 }),
    row("unknown-recent", 1, { model: "unknown" }),
    row("unknown-recent", 1, { at: "2026-12-04T12:00:00.000Z" }),
    row("rollup", 1, { source: "copilot", model: "gpt-6-luna", granularity: "session" }),
    row("different-tool", 1, { source: "copilot-chat", model: "gpt-6-luna" }),
  ] });
  const report = ledger.report(options);
  const { sessions, ...rest } = ledger.report({ ...options, contextFill: sessionsWithContext });
  const fill = (id, source = "codex") => sessions.find(row => row.id === id && row.source === source).contextFill;
  assert.equal(sessions.find(row => row.id === "shared" && row.source === "codex").model, "gpt-6.2-sol");
  assert.deepEqual(fill("shared"), { share: 0.5, model: "gpt-6.2-astra", tokens: 272_000 });
  assert.deepEqual(fill("shared", "claude-code"), { share: 1.1, model: "claude-opus-5-5", tokens: 1_000_000 });
  assert.equal(fill("older-main").share, 0.5);
  for (const id of ["changed", "missing", "zero", "unknown-recent"]) assert.equal(fill(id), null);
  assert.equal(fill("rollup", "copilot"), null);
  assert.equal(fill("different-tool", "copilot-chat"), null);
  assert.deepEqual({ ...rest, sessions: sessions.map(({ contextFill: _, ...row }) => row) }, report);
});

test("imported context uses Claude and Codex totals and stays unknown for Copilot helper calls", async t => {
  const ledger = setup(t);
  const home = mkdtempSync(join(tmpdir(), "harbor-context-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  function log(path, lines) {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, lines.map(line => JSON.stringify({ timestamp: at(2), ...line }) + "\n").join(""));
  }
  log(".claude/projects/example/claude.jsonl", [{
    type: "assistant", sessionId: "claude", message: { id: "msg_claude", model: "claude-sonnet-5-5", usage: {
      input_tokens: 50_000, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 50_000,
      cache_creation: { ephemeral_1h_input_tokens: 25_000 }, output_tokens: 10_000,
    } },
  }]);
  log(".codex/sessions/codex.jsonl", [
    { type: "session_meta", payload: { id: "codex", source: "cli" } },
    { type: "turn_context", payload: { model: "gpt-6.2-sol" } },
    { type: "token_usage_record", payload: { response_id: "resp_codex", usage: {
      input_tokens: 100_000, cached_input_tokens: 50_000, cache_write_input_tokens: 20_000, output_tokens: 10_000,
    } } },
  ]);
  log(".copilot/session-state/copilot/events.jsonl", [
    { type: "session.usage_record", data: { usage: { serviceRequestId: "copilot-usage", initiator: "user",
      model: "claude-opus-5.5", inputTokens: 200_000, cacheReadTokens: 100_000, cacheWriteTokens: 50_000, outputTokens: 10_000 } } },
    { type: "model.model_call_success", timestamp: at(3), data: { serviceRequestId: "copilot-helper",
      modelCall: { model: "gpt-6-luna", initiator: "agent" },
      responseUsage: { prompt_tokens: 2_000, completion_tokens: 20 }, copilotUsage: { total_nano_aiu: 1e8 } } },
  ]);
  log(".copilot/session-state/copilot-legacy/events.jsonl", [{
    type: "session.usage_record", data: { usage: { serviceRequestId: "copilot-legacy", initiator: "user",
      model: "claude-opus-5.5", inputTokens: 200_000, outputTokens: 10_000 } },
  }]);
  for (const importer of [importClaude, importCodex, importCopilot]) {
    await importer({ home, env: {}, state: {}, commit: batch => ledger.commitImport(batch) });
  }
  const { sessions } = ledger.report({ ...options, contextFill: sessionsWithContext });
  assert.deepEqual(sessions.map(row => [row.id, row.input, row.contextFill?.share ?? null]).sort(), [
    ["claude", 200_000, 0.2], ["codex", 100_000, 0.2], ["copilot", 202_000, null], ["copilot-legacy", 200_000, null],
  ]);
});
