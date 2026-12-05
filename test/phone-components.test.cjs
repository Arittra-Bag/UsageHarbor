"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { openLedger } = require("../desktop/ledger.cjs");
const query = require("../desktop/query.cjs");
const phone = require("../desktop/phone.cjs");

test("phone reports component subtotals without double counting or private fields", async t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-phone-components-"));
  let ledger, writer, db, server;
  t.after(async () => {
    try {
      if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    } finally {
      try { db?.close(); }
      finally {
        try { writer?.close(); }
        finally {
          try { ledger?.close(); }
          finally { rmSync(dir, { recursive: true, force: true }); }
        }
      }
    }
  });
  const file = join(dir, "usage.sqlite");
  ledger = openLedger(file);
  ledger.close(); ledger = null;
  writer = new DatabaseSync(file);
  const insert = writer.prepare("INSERT INTO calls (source, at, endpoint, status, project, session, input, output, cache_write, cache_write_1h, reasoning, cost) VALUES (?, '2026-06-15T12:00:00.000Z', 'sample', 200, '/synthetic/private', 'synthetic-session', ?, ?, ?, ?, ?, ?)");
  insert.run("codex", 100, 40, 20, 5, 7, 1);
  insert.run("codex", null, 3, 2, 0, 1, 1);
  insert.run("qwen", null, null, 4, 3, 2, null);
  insert.run("copilot", 7, 8, 0, null, 0, 1);
  writer.close(); writer = null;
  db = query.open(dir);
  const running = await phone.start({ data: () => phone.monthlyData(db) });
  server = running.server;
  const response = await new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${server.address().port}/data.json?token=${running.token}`, res => {
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
  });
  assert.equal(response.status, 200);
  const { monthly } = JSON.parse(response.body);
  const mixed = monthly.find(row => row.tool === "codex");
  const componentOnly = monthly.find(row => row.tool === "qwen");
  const complete = monthly.find(row => row.tool === "copilot");
  assert.deepEqual([mixed.tokens, mixed.cacheWrite, mixed.cacheWrite1h, mixed.reasoning, mixed.missingInput], [143, 22, 5, 8, 1]);
  assert.deepEqual([componentOnly.tokens, componentOnly.cacheWrite, componentOnly.cacheWrite1h, componentOnly.reasoning, componentOnly.missingInput, componentOnly.missingOutput], [0, 4, 3, 2, 1, 1]);
  assert.equal(complete.tokens, 15);
  const base = ["month", "tool", "cost", "tokens", "unpriced", "partial"];
  assert.deepEqual(Object.keys(mixed).sort(), [...base, "cacheWrite", "cacheWrite1h", "reasoning", "missingInput"].sort());
  assert.deepEqual(Object.keys(componentOnly).sort(), [...base, "cacheWrite", "cacheWrite1h", "reasoning", "missingInput", "missingOutput"].sort());
  assert.deepEqual(Object.keys(complete).sort(), base.sort());
  assert.doesNotMatch(response.body, /synthetic-session|synthetic\/private/);
});
