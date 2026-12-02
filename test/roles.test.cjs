"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { CHECKED, ROLES, WORK, NOTES, SOURCES, role, sessionLine, startLine, agentLine, defaultsLine, spawnText, pinsLine } = require("../desktop/roles.cjs");
const { loadCatalog, lookup } = require("../desktop/pricing.cjs");

test("every role row names its source page and the day it was checked", () => {
  assert.match(CHECKED, /^\d{4}-\d{2}-\d{2}$/);
  for (const row of ROLES) {
    assert.match(row.source, /^https:\/\/(code\.claude\.com\/docs|learn\.chatgpt\.com\/docs|docs\.github\.com\/en\/copilot)\//, `${row.tool} ${row.work} source`);
    assert.ok(SOURCES.has(row.source));
    assert.match(row.checked, /^\d{4}-\d{2}-\d{2}$/, `${row.tool} ${row.work} check date`);
    assert.ok(!Number.isNaN(Date.parse(row.checked)));
    assert.equal(typeof row.own, "boolean");
    assert.ok(row.title && row.note && row.name, `${row.tool} ${row.work} labels`);
  }
  for (const [tool, notes] of Object.entries(NOTES)) {
    for (const note of notes) {
      assert.ok(SOURCES.has(note.source) && note.title && note.text, `${tool} note source`);
      assert.match(note.checked, /^\d{4}-\d{2}-\d{2}$/);
    }
  }
  // A note quotes a vendor. It never names a winner of its own.
  for (const text of [...ROLES.map(row => row.note), ...Object.values(NOTES).flat().map(note => note.text)]) {
    assert.doesNotMatch(text, /\b(better|best|smarter|faster model|should|recommends?|routine)\b/i, text);
  }
});

test("each tool maps every kind of work to a priced model", () => {
  const { models } = loadCatalog();
  for (const tool of ["claude-code", "codex", "copilot"]) {
    assert.deepEqual(ROLES.filter(row => row.tool === tool).map(row => row.work), Object.keys(WORK));
    for (const work of Object.keys(WORK)) assert.ok(lookup(models, role(tool, work).id), `${tool} ${work} has no price`);
  }
  // Usage Harbor's own rows: no Anthropic doc names a review model, and Copilot's built-in explore, research and
  // code-review agents name older models that cost more per token.
  assert.deepEqual(ROLES.filter(row => row.own).map(row => `${row.tool} ${row.work}`), ["claude-code review", "copilot research", "copilot review"]);
  // The Subagents page lists reviewer agents under high, and its reviewer.toml example sets medium. The note says both.
  assert.equal(role("codex", "review").effort, "high");
  assert.match(role("codex", "review").note, /High effort for reviewer agents\. Its reviewer example runs Sol at medium$/);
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
  // Copilot CLI spells ids with dots, takes them in /model and agent frontmatter, and takes one when a subagent starts.
  assert.equal(sessionLine(role("copilot", "implementation")), "/model claude-sonnet-5.5");
  assert.equal(defaultsLine(role("copilot", "research")), "model: gpt-6-luna");
  assert.equal(spawnText(role("copilot", "architecture")), "claude-opus-5.5");
  assert.equal(pinsLine("copilot"), null);
});

// Copilot's per-token prices from GitHub's Models and pricing page on CHECKED, per 1M tokens. The note under the Copilot
// table says they match the prices shown, so a price list that moves away from them fails here until both are read again.
const COPILOT_PRICES = {
  "gpt-6-luna": { input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, output: 0.5,
    tiers: [{ above: 272000, input: 0.2, cacheRead: 0.02, cacheWrite: 0.25, output: 0.75 }] },
  "claude-opus-5.5": { input: 4, cacheRead: 0.2, cacheWrite: 5, output: 20, tiers: [] },
  "claude-sonnet-5.5": { input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 10, tiers: [] },
};

test("Copilot bills its role models at the prices the list shows", () => {
  const { models } = loadCatalog();
  const keys = ["input", "cacheRead", "cacheWrite", "output"];
  const pick = (entry, more = []) => Object.fromEntries([...more, ...keys].map(key => [key, entry[key]]));
  for (const row of ROLES.filter(row => row.tool === "copilot")) {
    const listed = lookup(models, row.id);
    const { tiers, ...flat } = COPILOT_PRICES[row.id];
    assert.deepEqual(pick(listed), flat, row.id);
    assert.deepEqual((listed.tiers ?? []).map(tier => pick(tier, ["above"])), tiers, `${row.id} tiers`);
  }
});

test("a start line runs the tool on a full id, in another folder through the tool's own variable", () => {
  assert.deepEqual(startLine(role("claude-code", "implementation")), { posix: "claude --model claude-sonnet-5-5", powershell: "claude --model claude-sonnet-5-5" });
  // A quote in a folder name closes nothing: POSIX shells end the quote and escape it, PowerShell doubles every kind it reads.
  const claude = startLine(role("claude-code", "research"), "/Users/o'neil/.claude-work");
  assert.equal(claude.posix, "CLAUDE_CONFIG_DIR='/Users/o'\\''neil/.claude-work' claude --model claude-haiku-5-5");
  const codex = startLine(role("codex", "research"), "C:\\Users\\o’neil\\.codex-work");
  assert.equal(codex.posix, "CODEX_HOME='C:\\Users\\o’neil\\.codex-work' codex --model gpt-6-luna -c model_reasoning_effort=high");
  assert.equal(codex.powershell, "& { $old = $env:CODEX_HOME; try { $env:CODEX_HOME = 'C:\\Users\\o’’neil\\.codex-work'; "
    + "codex --model gpt-6-luna -c model_reasoning_effort=high } finally { $env:CODEX_HOME = $old } }");
});

test("each tool's research model has the lowest price per token of its table, long prompt tier included", () => {
  // A card past the alert mark names it as the cheapest of the models below it.
  const { models } = loadCatalog();
  for (const tool of ["claude-code", "codex", "copilot"]) {
    const research = lookup(models, role(tool, "research").id);
    const highest = key => Math.max(research[key], ...(research.tiers ?? []).map(tier => tier[key] ?? 0));
    for (const row of ROLES.filter(row => row.tool === tool && row.work !== "research" && row.id !== role(tool, "research").id)) {
      const other = lookup(models, row.id);
      for (const key of ["input", "output"]) assert.ok(highest(key) < other[key], `${tool} research ${key} against ${row.id}`);
    }
  }
});
