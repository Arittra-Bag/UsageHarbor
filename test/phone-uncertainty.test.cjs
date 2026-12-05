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

test("phone monthly data preserves missing token counts and excludes private fields", async t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-phone-uncertainty-"));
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
  ledger.close();
  ledger = null;
  writer = new DatabaseSync(file);
  const insert = writer.prepare("INSERT INTO calls (source, at, endpoint, status, project, session, input, output, cost) VALUES (?, '2026-06-15T12:00:00.000Z', 'sample', 200, '/synthetic/private', 'synthetic-session', ?, ?, 1)");
  insert.run("codex", null, 4);
  insert.run("codex", 6, null);
  insert.run("codex", 2, 3);
  insert.run("copilot", 7, 8);
  writer.close();
  writer = null;
  db = query.open(dir);
  const running = await phone.start({ data: () => phone.monthlyData(db) });
  server = running.server;
  const { token } = running;
  const response = await new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${server.address().port}/data.json?token=${token}`, res => {
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
  });
  assert.equal(response.status, 200);
  const { monthly } = JSON.parse(response.body);
  const mixed = monthly.find(row => row.tool === "codex");
  const complete = monthly.find(row => row.tool === "copilot");
  assert.deepEqual([mixed.tokens, mixed.missingInput, mixed.missingOutput], [15, 1, 1]);
  assert.equal(complete.tokens, 15);
  assert.equal(Object.hasOwn(complete, "missingInput"), false);
  assert.equal(Object.hasOwn(complete, "missingOutput"), false);
  for (const row of monthly) assert.deepEqual(Object.keys(row).sort(),
    (row === mixed ? ["month", "tool", "cost", "tokens", "unpriced", "partial", "missingInput", "missingOutput"]
      : ["month", "tool", "cost", "tokens", "unpriced", "partial"]).sort());
  assert.doesNotMatch(response.body, /synthetic-session|synthetic\/private/);
});
