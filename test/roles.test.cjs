"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { CHECKED, ROLES, WORK, SOURCES, role, sessionLine, agentLine, defaultsLine } = require("../desktop/roles.cjs");
const { loadCatalog, lookup } = require("../desktop/pricing.cjs");

test("every role row names its source page and the day it was checked", () => {
  assert.match(CHECKED, /^\d{4}-\d{2}-\d{2}$/);
  for (const row of ROLES) {
    assert.match(row.source, /^https:\/\/(code\.claude\.com|learn\.chatgpt\.com)\/docs\//, `${row.tool} ${row.work} source`);
    assert.ok(SOURCES.has(row.source));
    assert.match(row.checked, /^\d{4}-\d{2}-\d{2}$/, `${row.tool} ${row.work} check date`);
    assert.ok(!Number.isNaN(Date.parse(row.checked)));
    assert.equal(typeof row.own, "boolean");
    assert.ok(row.title && row.note && row.name, `${row.tool} ${row.work} labels`);
  }
});

test("each tool maps every kind of work to a priced model", () => {
  const { models } = loadCatalog();
  for (const tool of ["claude-code", "codex"]) {
    assert.deepEqual(ROLES.filter(row => row.tool === tool).map(row => row.work), Object.keys(WORK));
    for (const work of Object.keys(WORK)) assert.ok(lookup(models, role(tool, work).id), `${tool} ${work} has no price`);
  }
  // Only the Claude Code review row is Usage Harbor's own, since no doc names a model for review.
  assert.deepEqual(ROLES.filter(row => row.own).map(row => `${row.tool} ${row.work}`), ["claude-code review"]);
});

test("lines to copy use each tool's own syntax", () => {
  assert.equal(sessionLine(role("claude-code", "implementation")), "/model sonnet");
  assert.equal(agentLine(role("claude-code", "research")), "model: haiku");
  assert.equal(defaultsLine(role("claude-code", "research")), "model: haiku");
  assert.equal(sessionLine(role("codex", "implementation")), 'model = "gpt-6.2-sol"');
  assert.equal(agentLine(role("codex", "review")), 'model = "gpt-6.2-sol"\nmodel_reasoning_effort = "high"');
  assert.equal(defaultsLine(role("codex", "research")), '[agents]\ndefault_subagent_model = "gpt-6-luna"\ndefault_subagent_reasoning_effort = "high"');
});
