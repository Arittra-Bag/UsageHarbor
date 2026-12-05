"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const { serve } = require("../cli/mcp.cjs");

test("fragmented input recovers after an oversized line and rejects an incomplete line", { timeout: 5000 }, async () => {
  const input = new PassThrough(), output = new PassThrough();
  let received = "";
  const done = new Promise(resolve => output.on("data", chunk => {
    received += chunk.toString();
    if (received.split("\n").length - 1 === 4) resolve();
  }));
  serve(input, output);
  const initialize = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: {} } });
  const notify = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });
  input.write(initialize.slice(0, 20));
  await new Promise(resolve => setImmediate(resolve));
  input.write(initialize.slice(20) + "\n" + notify.slice(0, 12));
  await new Promise(resolve => setImmediate(resolve));
  input.write(notify.slice(12) + "\n" + "x".repeat(40000));
  await new Promise(resolve => setImmediate(resolve));
  input.write("x".repeat(30000) + "\n" + JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }) + "\n");
  input.end("{");
  await done;
  const rows = received.trim().split("\n").map(JSON.parse);
  assert.equal(rows[0].result.protocolVersion, "2025-11-25");
  assert.deepEqual([rows[1].error.code, rows[2].result, rows[3].error.code], [-32600, {}, -32600]);
  assert.equal(rows[3].error.message, "Incomplete input");
});
