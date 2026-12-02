"use strict";
// Which model each kind of work gets, per tool, from the vendors' own docs. Every row links the page it comes from and
// the day that page was read. own marks a row no doc settles, which the window labels as Usage Harbor's own mapping.
// Read every page again when a vendor ships or renames a model, and move CHECKED.
const CHECKED = "2026-12-02";
const CLAUDE_COSTS = "https://code.claude.com/docs/en/costs";
const CLAUDE_SUBAGENTS = "https://code.claude.com/docs/en/sub-agents";
const CLAUDE_MODELS = "https://code.claude.com/docs/en/model-config";
const CODEX_MODELS = "https://learn.chatgpt.com/docs/models";
const CODEX_SUBAGENTS = "https://learn.chatgpt.com/docs/agent-configuration/subagents";
const COPILOT_CLI = "https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference";
const COPILOT_MODELS = "https://docs.github.com/en/copilot/reference/ai-models/supported-models";
const COPILOT_PRICING = "https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing";

// work is research, architecture, implementation or review. id is the full model id as the tool spells it (Copilot CLI
// writes claude-sonnet-5.5), which every copied line uses so it stays on this version when an alias moves to a newer one.
// The price lookup turns its dots into dashes. alias is what Claude Code's Agent tool takes when Claude starts a subagent.
// effort is Codex's model_reasoning_effort.
const ROLES = [
  { tool: "claude-code", work: "research", id: "claude-haiku-5-5", alias: "haiku", name: "Haiku 5.5", source: CLAUDE_SUBAGENTS, title: "Subagents",
    checked: CHECKED, own: false, note: "Haiku for fast, low-cost subagents such as searches" },
  { tool: "claude-code", work: "architecture", id: "claude-opus-5-5", alias: "opus", name: "Opus 5.5", source: CLAUDE_COSTS, title: "Manage costs",
    checked: CHECKED, own: false, note: "Opus for complex architectural decisions and multi-step reasoning" },
  { tool: "claude-code", work: "implementation", id: "claude-sonnet-5-5", alias: "sonnet", name: "Sonnet 5.5", source: CLAUDE_COSTS, title: "Manage costs",
    checked: CHECKED, own: false, note: "The Claude Code docs suggest it for most coding, and it costs less than Opus" },
  { tool: "claude-code", work: "review", id: "claude-sonnet-5-5", alias: "sonnet", name: "Sonnet 5.5", source: CLAUDE_COSTS, title: "Manage costs",
    checked: CHECKED, own: true, note: "No doc names a model for review" },
  { tool: "codex", work: "research", id: "gpt-6-luna", name: "GPT-6 Luna", effort: "high", source: CODEX_SUBAGENTS, title: "Subagents",
    checked: CHECKED, own: false, note: "Luna for fast scans, at High effort as the Models page advises" },
  { tool: "codex", work: "architecture", id: "gpt-6.2-astra", name: "GPT-6.2 Astra", source: CODEX_MODELS, title: "Models",
    checked: CHECKED, own: false, note: "Astra for the hardest end-to-end work" },
  { tool: "codex", work: "implementation", id: "gpt-6.2-sol", name: "GPT-6.2 Sol", source: CODEX_MODELS, title: "Models",
    checked: CHECKED, own: false, note: "The Codex docs suggest it for everyday work such as editing code" },
  { tool: "codex", work: "review", id: "gpt-6.2-sol", name: "GPT-6.2 Sol", effort: "high", source: CODEX_SUBAGENTS, title: "Subagents",
    checked: CHECKED, own: false, note: "The Subagents page suggests High effort for reviewer agents. Its reviewer example runs Sol at medium" },
  { tool: "copilot", work: "research", id: "gpt-6-luna", name: "GPT-6 Luna", source: COPILOT_CLI, title: "CLI command reference",
    checked: CHECKED, own: true, note: "The built-in explore agent runs GPT-5.6 Luna and the research agent Claude Haiku 4.5. GPT-6 Luna costs less per token than either" },
  { tool: "copilot", work: "architecture", id: "claude-opus-5.5", name: "Claude Opus 5.5", source: COPILOT_CLI, title: "CLI command reference",
    checked: CHECKED, own: false, note: "The CLI reference names it for high-capability complex tasks" },
  { tool: "copilot", work: "implementation", id: "claude-sonnet-5.5", name: "Claude Sonnet 5.5", source: COPILOT_CLI, title: "CLI command reference",
    checked: CHECKED, own: false, note: "Copilot CLI's default model, which its reference names for general-purpose coding" },
  { tool: "copilot", work: "review", id: "claude-sonnet-5.5", name: "Claude Sonnet 5.5", source: COPILOT_CLI, title: "CLI command reference",
    checked: CHECKED, own: true, note: "The built-in code-review agent runs Claude Sonnet 4.6, which costs more per token" },
];
const WORK = { research: "Research and search", architecture: "Architecture and planning", implementation: "Implementation", review: "Review" };
// Notes under each tool's table, from the same vendors' docs: the context window the tool gives the models above, what a
// version needs, and how the tool bills them. The price list's own window is left out on purpose: it is the API maximum,
// and a tool can start lower, as Codex does.
const NOTES = {
  "claude-code": [{ source: CLAUDE_MODELS, title: "Model configuration", checked: CHECKED,
    text: "On the Anthropic API, Haiku 5.5, Sonnet 5.5 and Opus 5.5 each have a 1M token window in Claude Code. Sonnet 5.5 needs Claude Code 2.1.284 or later, Opus 5.5 2.1.280 and Haiku 5.5 2.1.293, so run claude update if one is refused." }],
  codex: [{ source: CODEX_MODELS, title: "Models", checked: CHECKED,
    text: "Codex starts GPT-6.2 Sol with a 500K token window and GPT-6.2 Astra with 272K. Both take up to 1M with model_context_window in config.toml. Codex lists both for its app and CLI, and names gpt-6.1-sol for a config shared with the IDE extension." }],
  copilot: [
    { source: COPILOT_MODELS, title: "Supported AI models", checked: CHECKED,
      text: "Copilot lists a 1M token window for GPT-6 Luna, Claude Opus 5.5 and Claude Sonnet 5.5. Its plan table leaves Claude Opus 5.5 out of Copilot Pro, and Copilot Free and Student get models through auto model selection only." },
    // test/roles.test.cjs holds Copilot's own prices from that day, so a price list that moves away from them fails.
    { source: COPILOT_PRICING, title: "Models and pricing", checked: CHECKED,
      text: "Copilot bills tokens in AI credits worth $0.01 each, at its own per-token prices, which matched the prices shown." },
  ],
};
// The only addresses the window may ask the system browser to open.
const SOURCES = new Set([...ROLES.map(row => row.source), ...Object.values(NOTES).flat().map(note => note.source)]);

const role = (tool, work) => ROLES.find(row => row.tool === tool && row.work === work);
const toml = row => [`model = "${row.id}"`, row.effort && `model_reasoning_effort = "${row.effort}"`].filter(Boolean).join("\n");
// The setting for the main session: a slash command in Claude Code and Copilot CLI, config.toml keys in Codex.
const sessionLine = row => row.tool === "codex" ? toml(row) : `/model ${row.id}`;
// A command that starts a new session on a row's model, in another folder through the tool's own variable when dir is
// given, for POSIX shells and PowerShell. Both tools take --model with a full id, and Codex an effort through -c, per
// https://code.claude.com/docs/en/cli-reference and https://learn.chatgpt.com/docs/cli/reference (read 2026-12-02).
const STARTS = { "claude-code": { command: "claude", variable: "CLAUDE_CONFIG_DIR" }, codex: { command: "codex", variable: "CODEX_HOME" } };
function startLine(row, dir = null) {
  const { command, variable } = STARTS[row.tool];
  const run = [command, "--model", row.id, row.effort && `-c model_reasoning_effort=${row.effort}`].filter(Boolean).join(" ");
  if (!dir) return { posix: run, powershell: run };
  // Quoted as the switch card's command is. In PowerShell the variable lasts for this one command, as in POSIX.
  return { posix: `${variable}='${dir.replace(/'/g, "'\\''")}' ${run}`,
    powershell: `& { $old = $env:${variable}; try { $env:${variable} = '${dir.replace(/['‘’‚‛]/g, "$&$&")}'; ${run} } finally { $env:${variable} = $old } }` };
}
// The setting in one agent's own file: frontmatter in Claude Code and Copilot CLI, a custom agent file in Codex.
const agentLine = row => row.tool === "codex" ? toml(row) : `model: ${row.id}`;
// The setting for subagents doing this row's work: [agents] defaults in Codex, the one subagent's own file in Claude Code.
const defaultsLine = row => row.tool === "codex"
  ? [`[agents]`, `default_subagent_model = "${row.id}"`, row.effort && `default_subagent_reasoning_effort = "${row.effort}"`].filter(Boolean).join("\n")
  : agentLine(row);
// How a prompt names a row's model so the agent can ask for it. Codex and Copilot CLI take the id, and Codex the effort,
// when a subagent starts. Claude Code's Agent tool takes only an alias, which pinsLine holds on the version named.
const spawnText = row => row.alias ? `${row.alias} (${row.name})` : [row.id, row.effort && `${row.effort} effort`].filter(Boolean).join(", ");
// settings.json keys that hold each alias the table uses on its version, or null where a prompt can name the id itself.
function pinsLine(tool) {
  const rows = ROLES.filter(row => row.tool === tool && row.alias);
  if (!rows.length) return null;
  const env = Object.fromEntries([...new Map(rows.map(row => [`ANTHROPIC_DEFAULT_${row.alias.toUpperCase()}_MODEL`, row.id]))].sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify({ env }, null, 2);
}

module.exports = { CHECKED, ROLES, WORK, NOTES, SOURCES, role, sessionLine, startLine, agentLine, defaultsLine, spawnText, pinsLine };
