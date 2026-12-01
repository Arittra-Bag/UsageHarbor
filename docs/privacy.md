# Privacy

Usage Harbor reads the usage logs your AI tools already keep and shows them on your computer. This page lists every file it reads, what it keeps, every request it sends and what it never does. Each point is checked against the code in `desktop/`.

## What it reads

Logs are opened read only. Usage Harbor never writes to a tool's log or database.

In the table, `~` is your home folder. Three folders change by system:

- `<config>` is `~/Library/Application Support` on macOS, `%APPDATA%` on Windows and `~/.config` (or `XDG_CONFIG_HOME`) on Linux.
- `<share>` is `~/.local/share` or `XDG_DATA_HOME` on every system.
- `**` means any folder below.

| Tool | Files it reads |
| --- | --- |
| Claude Code | `~/.claude/projects/**/*.jsonl`, `~/.config/claude/projects/**/*.jsonl`, and `projects` in each folder of `CLAUDE_CONFIG_DIR` |
| Codex | `sessions/**` and `archived_sessions/**` in `~/.codex` or `CODEX_HOME`, `.jsonl` and `.jsonl.zst` |
| OpenCode | `<share>/opencode/opencode.db`, `opencode-*.db` beside it, the file in `OPENCODE_DB`, and older `<share>/opencode/storage/message/**/*.json` |
| Gemini CLI | `~/.gemini/tmp/**/*.json` and `*.jsonl`, or the same under `GEMINI_CLI_HOME` |
| Copilot CLI | `~/.copilot/session-state/*/events.jsonl`, the `client_name` line of `workspace.yaml` beside it, and `~/.copilot/session-store.db` |
| Copilot Chat | `<config>/Code/User` and `<config>/Code - Insiders/User`, plus `~/.vscode-server/data/User` and `~/.vscode-server-insiders/data/User`: `workspaceStorage/*/chatSessions/*.json` and `*.jsonl`, `globalStorage/emptyWindowChatSessions`, and each workspace's `workspace.json` for the folder name |
| Cline, Roo Code, Kilo Code, Zoo Code | `globalStorage/<extension>/tasks/*/ui_messages.json` and `api_conversation_history.json` in the `User` folder of `<config>/Code`, `Code - Insiders`, `VSCodium`, `Cursor` and `Windsurf`, and of `~/.vscode-server/data` and `~/.vscode-server-insiders/data` |
| Cline CLI | `~/.cline/data/sessions/**/*.messages.json` and the task `.json` beside each, or the folder in `CLINE_SESSION_DATA_DIR`, `CLINE_DATA_DIR` or `CLINE_DIR` |
| Qwen Code | `~/.qwen/projects/**/*.jsonl` |
| Pi and forks | `**/*.jsonl` in `~/.pi/agent/sessions`, `~/.omp/agent/sessions`, `~/.prime/agent/sessions` and `session-artifacts`, `~/.senpi/agent/sessions`, `~/.omo/agent/sessions`, `~/.omo/agent/projects`, `~/.omo/senpi-task/children`, `~/.config/kimchi/harness/sessions` and `~/.gjc/agent/sessions` |
| OpenClaw | `agents/*/sessions/*.jsonl` and `agents/*/agent/openclaw-agent.sqlite` in `~/.openclaw`, `~/.clawdbot`, `~/.moltbot` and `~/.moldbot` |
| DeepSeek Harness | `~/.dsh/sessions/**/*.jsonl` and `*.jsonl.zstd`, or the same under `DSH_HOME` |
| Kilo CLI | `<share>/kilo/kilo*.db` |
| Zed | `threads/threads.db` in `~/Library/Application Support/Zed` on macOS, `%LOCALAPPDATA%\Zed` on Windows and `<share>/zed` on Linux |
| Antigravity | `~/.gemini/antigravity/conversations/*.db`, and the same under `antigravity-ide` and `antigravity-cli` |
| Grok Build | `~/.grok/sessions/**/updates.jsonl`, or the same under `GROK_HOME` |
| OpenClaude | `~/.openclaude/projects/**/*.jsonl` |
| Amp | `~/.local/share/amp/threads/*.json`, or `threads` in each folder of `AMP_DATA_DIR` |
| Kimi Code, Kimi CLI | `**/wire.jsonl` and `state.json` in `~/.kimi-code/sessions` (or `KIMI_CODE_HOME`), the Kimi desktop app's `kimi-code/home/sessions` on macOS, and `~/.kimi/sessions` (or `KIMI_SHARE_DIR`), plus the work folder list in `~/.kimi/kimi.json` |
| Mux | `~/.mux/sessions/**/chat.jsonl` and the project list in `~/.mux/config.json`, or the same under `MUX_ROOT` |
| Forge | `.forge.db` in `~/forge`, `~/.forge` or `FORGE_CONFIG` |
| Codebuff | `projects/**/chat-messages.json` in `~/.config/manicode`, `manicode-dev` and `manicode-staging`, or `FREEBUFF_CONFIG_DIR` |
| Command Code | `~/.commandcode/projects/**/*.jsonl` |
| ZCode | `~/.zcode/cli/db/db.sqlite` |
| Devin CLI | `<share>/devin/cli/sessions.db` |
| Augment | `~/.augment/sessions/*.json` |
| MiMo Code | `<share>/mimocode/mimocode*.db` |
| Jcode | `~/.jcode/sessions/*.json` and `*.journal.jsonl`, or the same under `JCODE_HOME` |
| Muse Code | `<share>/muse/sessions/**/session.jsonl` |
| IBM Bob | `tasks/*/ui_messages.json` in `<config>/IBM Bob/User/globalStorage/ibm.bob-code` and `<config>/Bob-IDE/User/globalStorage/ibm.bob-code` |
| Hermes | `state.db` and `profiles/*/state.db` in `~/.hermes`, `%LOCALAPPDATA%\hermes` on Windows, or `HERMES_HOME` |
| Goose | `sessions.db` in `<share>/goose/sessions`, also `~/Library/Application Support/goose/sessions` on macOS and `%APPDATA%\Block\goose\data\sessions` on Windows, or `data/sessions` in `GOOSE_PATH_ROOT` |
| Crush | `projects.json` in `<share>/crush` (`%LOCALAPPDATA%\crush` on Windows, or `CRUSH_GLOBAL_DATA`), then `.crush/crush.db` in each project folder it lists |
| Droid | `~/.factory/sessions/**/*.settings.json`, or the same under `FACTORY_DIR` |
| Mistral Vibe | `~/.vibe/logs/session/**` (session `meta.json`, `CURRENT`, `journal/*.jsonl` and generation state files), and `~/.vibe/config.toml`, of which it uses only the `active_model` line, or the same under `VIBE_HOME` |
| fx | `~/.fx/sessions/**/usage-v2.json` and `session.json` beside it, or the same under `FX_HOME` |

**Add another folder** in **Sources and settings** reads the same file names inside the folder you pick, for a second account. Each source can be turned off there, and a source that is off reads nothing.

On macOS and Windows Usage Harbor watches the folders above for changes. On Linux it checks the files every 20 seconds.

### Files it writes outside its own folder

Only one, and only if you ask. **Show real Claude limits** adds a statusline command to Claude Code's `settings.json` (in `~/.claude` or the first folder of `CLAUDE_CONFIG_DIR`). It backs the file up first to `settings.json.usage-harbor-backup`, and **Undo** puts back the statusline you had. The script it adds lives in Usage Harbor's own folder and makes no network calls.

## What it keeps

Usage Harbor keeps its data in the operating system's app data folder. **Show folder** in **Sources and settings** opens it.

- For each call: time, tool, model, provider, token counts (input, cache reads, cache writes, output, reasoning), the tool's own cost when it records one, the price worked out from the list, the folder name (not the full path), branch, session id, and whether a subagent made the call.
- The organization or account id a call was billed to, when the log names one, is kept only as the first 16 characters of its SHA-256 hash. The raw id never reaches the database.
- Limit readings: the percent used, when the window resets, where the reading came from and when it was seen.
- Where it stopped reading each log file, under that file's path, so it never reads the same lines twice. Folders you add are kept in its settings the same way.
- For relay calls, the last four characters of the API key, to tell keys apart. The key itself is never stored.
- An OpenAI Admin key, only if you enter one, in `secrets.json`, readable only by your user account on macOS and Linux.

It never keeps prompts, answers, tool output or file contents. No email address is stored. The database has an email field for seats that nothing fills yet, and nothing in the database leaves this machine unless you export it.

**Export CSV** saves every stored call to a file you pick.

## Every network request

Usage Harbor sends two requests on its own, each at most once a day. Both can be turned off.

| Request | Where it goes | What it sends | How to turn it off |
| --- | --- | --- | --- |
| Price list | `raw.githubusercontent.com`, the LiteLLM `model_prices_and_context_window.json` file | A plain download. Nothing about your usage. | **Update daily** in **Sources and settings** |
| Release check | `api.github.com/repos/Arittra-Bag/UsageHarbor/releases/latest` | A plain request with the user agent `UsageHarbor`. Nothing about your usage. It only shows a notice, and the release page opens only when you click. | **Check for updates** in **Sources and settings** |

Two more features send requests, and only when you set them up with your own keys.

| Feature | Where it goes | What it sends |
| --- | --- | --- |
| Relay | `api.openai.com` or `api.anthropic.com` | The calls your own tools send through it, with their own keys. It runs on 127.0.0.1 only and makes no request of its own. |
| OpenAI report | `api.openai.com` | Your OpenAI Admin key, to read your organization's usage and cost for the last seven days. |

The window itself cannot make network requests. Its content policy blocks every connection.

## What it never does

- It never reads a login. It does not open `auth.json`, credential files, Amp's `secrets.json`, Augment's `session.json`, cookies or the OS keychain, even in a folder you add.
- It never sends telemetry, crash reports or analytics. There is no account.
- It never spends tokens. It does not run any AI tool or call a model on its own. The relay only forwards calls your tools already make.
- It never downloads or installs an update by itself.
