"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { phoneResponse } = require("./phone-test-helper.cjs");

test("phone monthly data preserves missing token counts and excludes private fields", async t => {
  const response = await phoneResponse(t, "harbor-phone-uncertainty-", writer => {
    const insert = writer.prepare("INSERT INTO calls (source, at, endpoint, status, project, session, input, output, cost) VALUES (?, '2026-06-15T12:00:00.000Z', 'sample', 200, '/synthetic/private', 'synthetic-session', ?, ?, 1)");
    insert.run("codex", null, 4);
    insert.run("codex", 6, null);
    insert.run("codex", 2, 3);
    insert.run("copilot", 7, 8);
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
