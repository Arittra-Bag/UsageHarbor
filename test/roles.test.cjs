"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { CHECKED, ROLES, WORK, WINDOWS, SOURCES, role, sessionLine, agentLine, defaultsLine, spawnText, pinsLine } = require("../desktop/roles.cjs");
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
  for (const [tool, window] of Object.entries(WINDOWS)) {
    assert.ok(SOURCES.has(window.source) && window.title && window.text, `${tool} window source`);
    assert.match(window.checked, /^\d{4}-\d{2}-\d{2}$/);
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

test("lines to copy use each tool's own syntax and pin full ids", () => {
  // Full ids, never aliases: an alias follows the provider's newest model, so a line could land on another version.
  assert.equal(sessionLine(role("claude-code", "implementation")), "/model claude-sonnet-5-5");
  assert.equal(agentLine(role("claude-code", "research")), "model: claude-haiku-5-5");
  assert.equal(defaultsLine(role("claude-code", "research")), "model: claude-haiku-5-5");
  for (const row of ROLES) assert.match(agentLine(row), new RegExp(row.id.replace(/\./g, "\\.")), `${row.tool} ${row.work} line pins ${row.id}`);
  // Claude Code's Agent tool takes an alias, so its prompt names one and the pins hold it on the version shown.
  assert.equal(spawnText(role("claude-code", "architecture")), "opus (Opus 5.5)");
  assert.equal(spawnText(role("codex", "research")), "gpt-6-luna, high effort");
  const pins = JSON.parse(pinsLine("claude-code")).env;
  for (const row of ROLES.filter(row => row.alias)) assert.equal(pins[`ANTHROPIC_DEFAULT_${row.alias.toUpperCase()}_MODEL`], row.id);
  assert.equal(pinsLine("codex"), null);
  assert.equal(sessionLine(role("codex", "implementation")), 'model = "gpt-6.2-sol"');
  assert.equal(agentLine(role("codex", "review")), 'model = "gpt-6.2-sol"\nmodel_reasoning_effort = "high"');
  assert.equal(defaultsLine(role("codex", "research")), '[agents]\ndefault_subagent_model = "gpt-6-luna"\ndefault_subagent_reasoning_effort = "high"');
});
