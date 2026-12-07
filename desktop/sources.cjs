'use strict';

// Every tool Usage Harbor reads, in the order the app lists them. One list, so the importers, the ledger, the main
// process and the window cannot disagree. prefix: how the source's saved read positions start, so a clean read can
// forget them. folders: the person can add a second folder for it, for a second account.
const SOURCES = [
  { id: 'claude-code', name: 'Claude Code', prefix: 'claude:', folders: true, subscriptionProvider: 'anthropic' },
  { id: 'codex', name: 'Codex', prefix: 'codex:', folders: true, subscriptionProvider: 'openai' },
  { id: 'opencode', name: 'OpenCode', prefix: 'opencode:' },
  { id: 'gemini', name: 'Gemini CLI', prefix: 'gemini:', folders: true },
  { id: 'copilot', name: 'Copilot CLI', prefix: 'copilot:', folders: true },
  { id: 'copilot-chat', name: 'Copilot Chat', prefix: 'copilot-chat:', folders: true },
  { id: 'cline', name: 'Cline, Cline CLI, Roo Code, Kilo Code, Zoo Code', prefix: 'cline', folders: true },
  { id: 'qwen', name: 'Qwen Code', prefix: 'qwen:', folders: true },
  { id: 'pi', name: 'Pi, OMP and forks', prefix: 'pi:', folders: true },
  { id: 'openclaw', name: 'OpenClaw', prefix: 'openclaw:', folders: true },
  { id: 'deepseek-harness', name: 'DeepSeek Harness', prefix: 'deepseek-harness:', folders: true },
  { id: 'kilo-cli', name: 'Kilo CLI', prefix: 'kilo-cli:', folders: true },
  { id: 'zed', name: 'Zed', prefix: 'zed:', folders: true },
  { id: 'antigravity', name: 'Antigravity', prefix: 'antigravity:', folders: true },
  { id: 'grok-build', name: 'Grok Build', prefix: 'grok-build:', folders: true },
  { id: 'openclaude', name: 'OpenClaude', prefix: 'openclaude:', folders: true },
  { id: 'amp', name: 'Amp', prefix: 'amp:', folders: true },
  { id: 'kimi', name: 'Kimi Code, Kimi CLI', prefix: 'kimi:', folders: true },
  { id: 'mux', name: 'Mux', prefix: 'mux:', folders: true },
  { id: 'forge', name: 'Forge', prefix: 'forge:' },
  { id: 'codebuff', name: 'Codebuff', prefix: 'codebuff:', folders: true },
  { id: 'command-code', name: 'Command Code', prefix: 'command-code:', folders: true },
  { id: 'zcode', name: 'ZCode', prefix: 'zcode:' },
  { id: 'devin-cli', name: 'Devin CLI', prefix: 'devin-cli:', folders: true },
  { id: 'augment', name: 'Augment', prefix: 'augment:', folders: true },
  { id: 'mimo-code', name: 'MiMo Code', prefix: 'mimo-code:', folders: true },
  { id: 'jcode', name: 'Jcode', prefix: 'jcode:', folders: true },
  { id: 'muse-code', name: 'Muse Code', prefix: 'muse-code:', folders: true },
  { id: 'ibm-bob', name: 'IBM Bob', prefix: 'ibm-bob:', folders: true },
  { id: 'hermes', name: 'Hermes', prefix: 'hermes:', folders: true },
  { id: 'goose', name: 'Goose', prefix: 'goose:', folders: true },
  { id: 'crush', name: 'Crush', prefix: 'crush:' },
  { id: 'droid', name: 'Droid', prefix: 'droid:', folders: true },
  { id: 'mistral-vibe', name: 'Mistral Vibe', prefix: 'mistral-vibe:', folders: true },
  { id: 'fx', name: 'fx', prefix: 'fx:', folders: true },
];

const LIMIT_SOURCES = { claude: 'claude-code', codex: 'codex', copilot: 'copilot' };
const serverLimitKey = (source, server) => `server:${source}:${server}`;

module.exports = { SOURCES, LIMIT_SOURCES, serverLimitKey };
