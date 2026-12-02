"use strict";
// Which model each kind of work gets, per tool, from the vendors' own docs. Every row links the page it comes from and
// the day that page was read. own marks a row no doc settles, which the window labels as Usage Harbor's own mapping.
// Read every page again when a vendor ships or renames a model, and move CHECKED.
const CHECKED = "2026-12-02";
const CLAUDE_COSTS = "https://code.claude.com/docs/en/costs";
const CLAUDE_SUBAGENTS = "https://code.claude.com/docs/en/sub-agents";
const CODEX_MODELS = "https://learn.chatgpt.com/docs/models";
const CODEX_SUBAGENTS = "https://learn.chatgpt.com/docs/agent-configuration/subagents";

// work is research, architecture, implementation or review. model is what the tool's own setting takes, id the price
// list entry, effort Codex's model_reasoning_effort.
const ROLES = [
  { tool: "claude-code", work: "research", model: "haiku", id: "claude-haiku-5-5", name: "Haiku", source: CLAUDE_SUBAGENTS, title: "Subagents",
    checked: CHECKED, own: false, note: "Haiku for fast, low-cost subagents such as searches" },
  { tool: "claude-code", work: "architecture", model: "opus", id: "claude-opus-5-5", name: "Opus", source: CLAUDE_COSTS, title: "Manage costs",
    checked: CHECKED, own: false, note: "Opus for complex architectural decisions and multi-step reasoning" },
  { tool: "claude-code", work: "implementation", model: "sonnet", id: "claude-sonnet-5-5", name: "Sonnet", source: CLAUDE_COSTS, title: "Manage costs",
    checked: CHECKED, own: false, note: "The Claude Code docs suggest it for most coding, and it costs less than Opus" },
  { tool: "claude-code", work: "review", model: "sonnet", id: "claude-sonnet-5-5", name: "Sonnet", source: CLAUDE_COSTS, title: "Manage costs",
    checked: CHECKED, own: true, note: "No doc names a model for review" },
  { tool: "codex", work: "research", model: "gpt-6-luna", id: "gpt-6-luna", name: "GPT-6 Luna", effort: "high", source: CODEX_SUBAGENTS, title: "Subagents",
    checked: CHECKED, own: false, note: "Luna for fast scans, at High effort as the Models page advises" },
  { tool: "codex", work: "architecture", model: "gpt-6.2-astra", id: "gpt-6.2-astra", name: "GPT-6.2 Astra", source: CODEX_MODELS, title: "Models",
    checked: CHECKED, own: false, note: "Astra for the hardest end-to-end work" },
  { tool: "codex", work: "implementation", model: "gpt-6.2-sol", id: "gpt-6.2-sol", name: "GPT-6.2 Sol", source: CODEX_MODELS, title: "Models",
    checked: CHECKED, own: false, note: "The Codex docs suggest it for everyday work such as editing code" },
  { tool: "codex", work: "review", model: "gpt-6.2-sol", id: "gpt-6.2-sol", name: "GPT-6.2 Sol", effort: "high", source: CODEX_SUBAGENTS, title: "Subagents",
    checked: CHECKED, own: false, note: "High effort for reviewer agents, with Sol as in the reviewer example" },
];
const WORK = { research: "Research and search", architecture: "Architecture and planning", implementation: "Implementation", review: "Review" };
// The only addresses the window may ask the system browser to open.
const SOURCES = new Set(ROLES.map(row => row.source));

const role = (tool, work) => ROLES.find(row => row.tool === tool && row.work === work);
const toml = row => [`model = "${row.model}"`, row.effort && `model_reasoning_effort = "${row.effort}"`].filter(Boolean).join("\n");
// The setting for the main session: a slash command in Claude Code, config.toml keys in Codex.
const sessionLine = row => row.tool === "codex" ? toml(row) : `/model ${row.model}`;
// The setting in one agent's own file: subagent frontmatter in Claude Code, a custom agent file in Codex.
const agentLine = row => row.tool === "codex" ? toml(row) : `model: ${row.model}`;
// The setting that puts every subagent on this row's model. Codex has [agents] defaults, Claude Code only per agent.
const defaultsLine = row => row.tool === "codex"
  ? [`[agents]`, `default_subagent_model = "${row.model}"`, row.effort && `default_subagent_reasoning_effort = "${row.effort}"`].filter(Boolean).join("\n")
  : agentLine(row);

module.exports = { CHECKED, ROLES, WORK, SOURCES, role, sessionLine, agentLine, defaultsLine };
