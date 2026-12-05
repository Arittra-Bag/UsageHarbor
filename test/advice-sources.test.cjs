"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { createImporter } = require("../desktop/importers/index.cjs");
const { logAdvice } = require("../desktop/advice.cjs");

const at = "2026-01-20T12:00:00.000Z";
const ms = Date.parse(at);
const prices = { heavy: { input: 5, output: 20 } };

function write(home, name, value, lines = false) {
  const file = path.join(home, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines ? value.map(item => JSON.stringify(item)).join("\n") + "\n" : JSON.stringify(value));
  return file;
}

function database(home, name, schema, insert) {
  const file = path.join(home, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(schema);
  insert(db);
  db.close();
}

test("each enabled importer yields independently identified response findings", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "harbor-advice-sources-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const usage = { input_tokens: 1800, cache_read_input_tokens: 200, output_tokens: 10 };
  const message = { id: "response", model: "heavy", role: "assistant", usage };
  write(home, ".openclaude/projects/p/s.jsonl", [{ type: "assistant", uuid: "one", timestamp: at, sessionId: "s", message }], true);
  write(home, ".qwen/projects/p/chats/s.jsonl", [{ type: "assistant", uuid: "one", timestamp: at, sessionId: "s", model: "heavy",
    usageMetadata: { promptTokenCount: 2000, cachedContentTokenCount: 200, candidatesTokenCount: 10 } }], true);
  write(home, ".gemini/tmp/p/chats/s.jsonl", [{ id: "one", sessionId: "s", timestamp: at, type: "gemini", model: "heavy",
    tokens: { input: 2000, cached: 200, output: 10 } }], true);
  write(home, ".local/share/amp/threads/s.json", { id: "s", messages: [{ role: "assistant", messageId: 1, usage: { cacheReadInputTokens: 200 } }],
    usageLedger: { events: [{ id: "one", timestamp: at, model: "heavy", tokens: { input: 1800, output: 10 }, toMessageId: 1 }] } });
  write(home, ".mux/sessions/s/chat.jsonl", [{ id: "one", role: "assistant", metadata: { model: "heavy", timestamp: ms,
    usage: { inputTokens: 2000, cachedInputTokens: 200, outputTokens: 10 } } }], true);
  write(home, ".commandcode/projects/p/s.jsonl", [{ type: "session", id: "s", timestamp: at },
    { type: "message", id: "one", timestamp: at, model: "heavy", message: { role: "assistant", meta: { messageId: "one" } },
      usage: { inputTokens: 2000, cacheReadTokens: 200, outputTokens: 10 } }], true);
  write(home, ".openclaw/agents/main/sessions/s.jsonl", [{ type: "message", id: "one", timestamp: at,
    message: { role: "assistant", model: "heavy", timestamp: ms, usage: { input: 1800, cacheRead: 200, output: 10 } } }], true);
  write(home, ".kimi-code/sessions/wd_fixture_0123456789ab/session_s/agents/main/wire.jsonl", [
    { type: "llm.request", model: "heavy", time: ms },
    { type: "usage.record", model: "heavy", usageScope: "turn", time: ms,
      usage: { inputOther: 1800, inputCacheRead: 200, output: 10 } }], true);
  write(home, ".kimi/sessions/fixture/legacy/wire.jsonl", [{ timestamp: ms / 1000,
    message: { type: "StatusUpdate", payload: { model: "heavy", token_usage: { input_other: 1800, input_cache_read: 200, output: 10 } } } }], true);
  const msg = JSON.stringify({ role: "assistant", modelID: "heavy", providerID: "fixture", time: { created: ms, completed: ms + 1 },
    tokens: { input: 1800, cache: { read: 200 }, output: 10 } });
  database(home, ".local/share/mimocode/mimocode.db", "CREATE TABLE message (id TEXT, session_id TEXT, data TEXT)", db => {
    db.prepare("INSERT INTO message VALUES (?, ?, ?)").run("one", "s", msg);
  });
  database(home, ".local/share/kilo/kilo.db", "CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)", db => {
    db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run("one", "s", ms, ms, msg);
  });
  database(home, ".zcode/cli/db/db.sqlite", `CREATE TABLE session (id TEXT, directory TEXT);
    CREATE TABLE model_usage (id TEXT, session_id TEXT, model_id TEXT, input_tokens INTEGER, output_tokens INTEGER,
      cache_read_input_tokens INTEGER, started_at INTEGER, completed_at INTEGER, reasoning_tokens INTEGER)`, db => {
    db.prepare("INSERT INTO session VALUES (?, ?)").run("s", "/fixture");
    db.prepare("INSERT INTO model_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run("one", "s", "heavy", 2000, 10, 200, ms, ms + 1, 0);
  });
  database(home, ".local/share/devin/cli/sessions.db", `CREATE TABLE message_nodes
    (row_id INTEGER PRIMARY KEY, session_id TEXT, created_at INTEGER, chat_message TEXT)`, db => {
    const data = { role: "assistant", metadata: { request_id: "one", generation_model: "heavy", created_at: at,
      metrics: { input_tokens: 1800, cache_read_tokens: 200, output_tokens: 10 } } };
    db.prepare("INSERT INTO message_nodes VALUES (?, ?, ?, ?)").run(1, "s", ms, JSON.stringify(data));
  });
  write(home, ".cline/data/sessions/s/s.json", { session_id: "s", model: "heavy", started_at: ms });
  write(home, ".cline/data/sessions/s/s.messages.json", { sessionId: "s", messages: [{ role: "assistant", id: "one", ts: ms,
    metrics: { inputTokens: 2000, cacheReadTokens: 200, outputTokens: 10 } }] });
  write(home, ".copilot/session-state/s/events.jsonl", [
    { type: "session.start", id: "start", timestamp: at, data: { sessionId: "s", selectedModel: "heavy" } },
    { type: "session.usage_record", id: "one", timestamp: at, data: { usage: { model: "heavy", serviceRequestId: "one",
      inputTokens: 2000, cacheReadTokens: 200, outputTokens: 10 } } }], true);
  write(home, ".jcode/sessions/session_s.json", { id: "s", model: "heavy", messages: [{ id: "one", role: "assistant", timestamp: at,
    token_usage: { input_tokens: 2000, cache_read_input_tokens: 200, output_tokens: 10 } }] });
  write(home, ".dsh/sessions/p/s/session.v3.jsonl", [{ type: "session", version: 3, id: "s", createdAt: ms, isSeeded: false },
    { type: "turn/start", seq: 0, time: ms, data: { turn: 1 } },
    { type: "assistant/message", seq: 1, time: ms, data: { turn: 1, step: 1,
      message: { role: "assistant", source: { model: "heavy" } },
      usage: { inputTokens: 1800, cacheReadTokens: 200, outputTokens: 10 } } }], true);
  const varint = n => { const bytes = []; while (n > 127) { bytes.push((n % 128) | 128); n = Math.floor(n / 128); } return [...bytes, n]; };
  const num = (field, n) => [...varint(field * 8), ...varint(n)];
  const len = (field, bytes) => [...varint(field * 8 + 2), ...varint(bytes.length), ...bytes];
  const wire = Buffer.from(len(1, [...len(4, [...num(2, 1800), ...num(3, 10), ...num(5, 200)]), ...len(19, Buffer.from("heavy"))]));
  const anti = ".gemini/antigravity/conversations/s.db";
  database(home, anti, "CREATE TABLE gen_metadata (idx INTEGER, data BLOB); CREATE TABLE steps (idx INTEGER, metadata BLOB)", db => {
    db.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(1, wire);
  });
  fs.utimesSync(path.join(home, anti), new Date(ms), new Date(ms));
  const rows = [];
  const importer = createImporter({ home, env: {}, platform: "linux", state: {}, commit: async batch => rows.push(...batch.rows) });
  const summary = await importer.runOnce();
  const sources = ["openclaude", "qwen", "gemini", "amp", "mux", "command-code", "openclaw", "mimo-code", "kilo-cli", "zcode", "devin-cli",
    "cline", "copilot", "deepseek-harness", "jcode"];
  for (const excluded of ["antigravity", "kimi"]) {
    const imported = rows.filter(row => row.source === excluded);
    assert.equal(imported.length, excluded === "kimi" ? 2 : 1);
    assert.deepEqual(logAdvice(imported, prices, ms), []);
  }
  for (const source of sources) {
    const imported = rows.filter(row => row.source === source);
    assert.equal(imported.length, 1, `${source}: ${summary.sources.find(item => item.id === source)?.error ?? "missing row"}`);
    const findings = logAdvice(imported.map(row => ({ ...row, cost: 1 })), prices, ms);
    assert.deepEqual(findings.map(item => item.kind).sort(), ["low-cache", "tiny-output"], source);
    assert.equal(findings[0].sessions[0].source, source);
  }
});
