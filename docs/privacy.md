# Privacy

Usage Harbor reads the usage logs your AI tools already keep and shows them on your computer. This page lists every file it reads, what it never reads, what it keeps and where, every network request it can make, and which features are opt-in. Each point is checked against the code in `desktop/`.

## What it reads

### Usage logs, per tool

Logs are opened read only. Usage Harbor never changes a tool's log or the data in its database. Opening a SQLite database read only can still leave its `-shm` and `-wal` side files next to it, because SQLite needs them to read a database that another program is writing. They hold no data from Usage Harbor.

The CLI and local MCP server use the same read-only access for Usage Harbor's ledger. Server filters and the weekly digest read the configured server and local folder labels from Usage Harbor's `settings.json` in the ledger folder. SQLite can leave `usage.sqlite-wal` and `usage.sqlite-shm` beside the ledger. The desktop app and report readers share them so readers can see commits the app has yet to copy into the main ledger file. SQLite can clean up the side files when a writer closes the ledger with no other connections open.

The `serve` command uses the local tool logs and databases listed below and reads the bundled `desktop/prices.json`. It writes `usage.sqlite` and SQLite's temporary `usage.sqlite-wal` and `usage.sqlite-shm` files in its own `Usage Harbor Server` data folder, next to the desktop data folder. `USAGE_HARBOR_DATA` or `USAGE_HARBOR_HOME` can point it to a different folder. The command gets its usage and limit readings directly from the tool logs on that machine.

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
| Qwen Code | `~/.qwen/projects/**/*.jsonl`, and the same under `QWEN_RUNTIME_DIR` or `QWEN_HOME` |
| Pi and forks | `**/*.jsonl` in `~/.pi/agent/sessions`, `~/.omp/agent/sessions`, `~/.prime/agent/sessions` and `session-artifacts`, `~/.senpi/agent/sessions`, `~/.omo/agent/sessions`, `~/.omo/agent/projects`, `~/.omo/senpi-task/children`, `~/.config/kimchi/harness/sessions` and `~/.gjc/agent/sessions`, plus `sessions` under `PI_CODING_AGENT_DIR` |
| OpenClaw | `agents/*/sessions/*.jsonl` and `agents/*/agent/openclaw-agent.sqlite` in `~/.openclaw`, `~/.clawdbot`, `~/.moltbot` and `~/.moldbot` |
| DeepSeek Harness | `~/.dsh/sessions/**/*.jsonl` and `*.jsonl.zstd`, or the same under `DSH_HOME` |
| Kilo CLI | `<share>/kilo/kilo*.db` |
| Zed | `threads/threads.db` in `~/Library/Application Support/Zed` on macOS, `%LOCALAPPDATA%\Zed` on Windows and `<share>/zed` on Linux |
| Antigravity | `~/.gemini/antigravity/conversations/*.db`, and the same under `antigravity-ide` and `antigravity-cli` |
| Grok Build | `~/.grok/sessions/**/updates.jsonl`, or the same under `GROK_HOME` |
| OpenClaude | `~/.openclaude/projects/**/*.jsonl`, and the same under `OPENCLAUDE_CONFIG_DIR` |
| Amp | `~/.local/share/amp/threads/*.json`, or `threads` in each folder of `AMP_DATA_DIR` |
| Kimi Code, Kimi CLI | `**/wire.jsonl` and `state.json` in `~/.kimi-code/sessions` (or `KIMI_CODE_HOME`), the Kimi desktop app's `kimi-code/home/sessions` on macOS, and `~/.kimi/sessions` (or `KIMI_SHARE_DIR`), plus the work folder list in `~/.kimi/kimi.json` |
| Mux (now Xum) | `sessions/**/chat.jsonl` and the project list in `config.json` under `~/.xum` and `~/.mux`, or under `XUM_ROOT` or `MUX_ROOT` |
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

**Add folder** in **Sources and settings** reads the same file names inside the folder you pick, for a second account. Each source can be turned off there, and a source that is off reads nothing.

On macOS and Windows Usage Harbor watches the folders above for changes. On Linux it checks the files every 20 seconds.

### Remote servers over SSH

Nothing here happens until you add a server under **Remote servers** in **Sources and settings**. Then Usage Harbor starts the system's own `ssh` (`/usr/bin/ssh`, or OpenSSH in `System32` on Windows), never one found through `PATH`, with your own SSH setup: your `~/.ssh/config`, keys, agent and known hosts, which ssh reads itself. Usage Harbor never opens them. It runs ssh in batch mode with a 10 second connect timeout, so ssh cannot ask for a password, a passphrase or a host key, and with port forwarding off. If you choose a key file, its path is stored only in Usage Harbor's own `settings.json` and handed to ssh with `-i`. Usage Harbor only checks that the path is a file on this computer. It never reads, copies or sends the key itself.

On the server, ssh runs one fixed command: `find` lists the usage logs and supported session database files in the folders below and `tar` sends them back through the same connection. The command uses the standard `cksum` utility before and after `tar` to check the sizes and checksums of the database files and their companions. Usage Harbor compares the results to see whether the files changed during the transfer. The command is built from the allowlist and the age of the last sync, never from anything you type. **Test connection** logs in the same way first and runs a fixed check that the server's `find` and `tar` have the options a sync needs. That check copies nothing. When the test works, Usage Harbor adds the server and starts its first sync at once. It copies the whole log files and database files listed below. These files can hold your prompts, answers and tool output. Nothing is written or installed on the server. Usage Harbor does not use rsync and does not start a local `tar`. It reads the stream itself.

#### Files copied from servers

| What is copied | From the server's home folder |
| --- | --- |
| Files ending in `.jsonl`, `.json`, `.jsonl.zst` or `.jsonl.zstd`, in any folder below | `.claude/projects`, `.config/claude/projects`, `.codex/sessions`, `.codex/archived_sessions`, `.gemini/tmp`, `.qwen/projects`, `.openclaude/projects`, `.commandcode/projects`, `.pi/agent/sessions`, `.omp/agent/sessions`, `.dsh/sessions`, `.grok/sessions`, `.kimi-code/sessions`, `.kimi/sessions`, `.mux/sessions`, `.xum/sessions`, `.factory/sessions`, `.augment/sessions` and `.local/share/amp/threads` |
| Cline, Roo Code, Kilo Code and IBM Bob task messages and API conversation history | The extensions' task folders under `.vscode-server` and `.vscode-server-insiders`, and IBM Bob's task folder under `.config/IBM Bob` or `.config/Bob-IDE` |
| Codebuff, Mistral Vibe, Jcode, fx and Muse Code usage logs | `.config/manicode*/projects`, `.vibe/logs/session`, `.jcode/sessions`, `.fx/sessions` and `.local/share/muse/sessions` |
| OpenCode, Kilo CLI, Goose, Hermes, OpenClaw, Copilot CLI, Forge, Devin CLI, MiMo Code and ZCode session databases, with their `-wal` and `-shm` companions when present | The default Linux database paths in the log table above. Crush is excluded. |

Never copied, even inside those folders: `.credentials.json`, `auth.json`, `oauth_creds.json`, `google_accounts.json`, `secrets.json`, `session.json`, `.claude.json`, and any file whose name holds `auth`, `oauth`, `token`, `secret`, `credential`, `keychain`, `.env`, `.pem`, `.key`, `id_rsa` or `id_ed25519`. The server is told to leave them out, and this computer drops them again if they arrive. Every other folder, `~/.ssh` included, is never asked for. Links on the server are not followed, and an entry with an absolute path, a `..` or a link is never saved.

The copies go to `remote/<host>` in Usage Harbor's own folder, laid out like the server's home folder. The app opens database copies read only. Its own usage database stores the usage fields listed below. The server row tells you when a new tool has a file over 200 MB or a database copy could not be read. One oversized database file or companion skips the group. An incomplete copy leaves the last good copy in place and the next sync retries it. A sync runs when you add a server or click **Sync now**. In **Sync servers**, **Auto** waits 5 minutes after a sync copies files and 30 minutes after a quiet or failed sync. Choose a fixed interval of 5 minutes, 30 minutes or one hour, or **Only when I click Sync now**.

Usage Harbor checks database groups in a temporary `.incoming-*` folder inside the server's `remote/<host>` folder. During replacement, the temporary folder also holds the previous files and `publishing.json`, which records the database's relative path and which files were there. A sync normally clears the temporary files when it ends. After an interruption, Usage Harbor uses the journal to restore the previous group before import, then clears the temporary folder. If recovery cannot finish, the temporary files stay for the next attempt. **Remove** deletes the server's folder, including temporary files and the journal. Calls already counted stay.

### Plan limits and accounts

When a server's mirrored Codex logs report plan limits, Usage Harbor saves the usage percentages and window times with the server ID in its local database. Plan limits shows current readings under the server's label. Removing the server hides those readings. The latest reading can remain in the database, and Usage Harbor prunes older quota history as it records new readings.

These files are read on their own schedule, not as usage logs.

| What | File | What is used |
| --- | --- | --- |
| Other Claude Code, Codex and Gemini CLI folders | The names of the entries in your home folder | Folders named `.claude-*` or `.codex-*` count when they hold `.claude.json` or `projects` (Claude Code), or `config.toml` or `sessions` (Codex). Folders named `.gemini-*` count when the `.gemini` folder inside holds `settings.json` or `tmp` (Gemini CLI). Only the names are checked. `.claude-swap-backup` is always skipped. Folders in `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `GEMINI_CLI_HOME` count too. Nothing in a Gemini CLI folder names its account, so none is read. |
| Claude Code account | `~/.claude.json` for the default folder, `.claude.json` inside each other Claude Code folder | From `oauthAccount`, only `emailAddress`, `organizationUuid`, `organizationName`, `organizationType`, `seatTier` and `organizationRole`. The file is parsed in memory and every other key is dropped. |
| Claude Code limits | The same `.claude.json` files, every 5 minutes | Only `cachedUsageUtilization`: the percent used, reset time and when Claude Code fetched it. |
| Claude desktop app limits | `Claude/plan-usage-history.json` in `~/Library/Application Support` on macOS, `~/AppData/Roaming` on Windows and `~/.config` on Linux | The newest sample's 5 hour and weekly percent, its time and its organization id. The id only picks the Claude Code folder signed in to the same organization, so the reading counts for that account. A sample whose organization no folder has is skipped. The raw id is never stored. |
| Statusline readings | `statusline/latest-<id>.json` in Usage Harbor's own folder, one for each Claude Code folder with the script, or `latest.json` from a script added before 2.1 | What the statusline script saved, only after you turn on **Show real Claude limits**. |

### Session files

The **Continue in another folder** card names the session to resume by listing the session files of the folder you are leaving: the `projects` folder of a Claude Code folder, the `sessions` folder of a Codex folder, or the `tmp/*/chats` folders of a Gemini CLI folder. Only file names and modification times are read, and only for a folder found on disk. For Claude Code the card also reads the start of a session file of 1 MiB or less, up to its first line of type `user` or `assistant`, because a session moved to the background leaves a small file with no messages that cannot be resumed. Only that type is checked and nothing is kept. A larger file is not read. A Gemini CLI file name holds only part of the session id, so the card also reads the first line of the newest chat file, its header, and keeps only the session id from it. The rest of the file is not read. A `.json` chat file from an older Gemini CLI build is one object with no header line, so that file is parsed whole in memory and only the session id is kept.

**Copy the session file first** on the **Continue in another folder** card looks for one Claude Code session in the `projects` folder, one Codex session in the `sessions` folder, or one Gemini CLI chat in the `tmp/*/chats` folders, of the account you are leaving. It reads that file's lines to check the session id, then copies it into the same place in the other folder. It never overwrites a file and never follows a link out of either folder. Nothing is copied until you click.

For Gemini CLI the copy also reads the `.project_root` file beside the chat's folder, which holds the project's path, and the `.project_root` files under `tmp` and `history` in the other folder, to find the name that folder uses for the same project. When the folder has no name for it, the copy makes a new folder under `tmp` and writes a `.project_root` file with the project's path into it, as Gemini CLI does itself. It never opens `oauth_creds.json`, `google_accounts.json` or `projects.json`.

### Phone view

Phone view is off until you turn it on in Settings. You select a private network address in Settings. It listens on that address, accepts peers from the same subnet, and serves limits and daily and monthly tool totals to anyone with its random session link. The link is created anew each time and is not saved. Turn the view off to close the listener. It does not include prompts, paths, session IDs or email addresses. The connection is unencrypted, so use it only on a network you trust. Only contiguous subnet masks from /8 through /30 are offered. Private addresses and subnets can include VPNs or routed networks. Choose a network you trust.

## What it never reads

- Login files. It never opens `auth.json`, `.credentials.json`, Gemini CLI's `oauth_creds.json`, Amp's `secrets.json` or Augment's `session.json`, even in a folder you add.
- Tokens and API keys. `.claude.json` can hold an API key next to the account fields. Usage Harbor parses that file in memory and keeps only the keys listed above, so a key in it is never stored or sent.
- The OS keychain. Usage Harbor never asks for keychain access.
- Prompts, answers and tool output for storage. Some logs hold them next to the token counts. Only the counts and the fields listed under [What it keeps](#what-it-keeps) are taken.
- Browser data, cookies and browser history.
- Anything on a server you add except the usage logs and supported session database files listed under [Remote servers over SSH](#remote-servers-over-ssh). Usage Harbor never opens your SSH keys or `~/.ssh/config` either. The `ssh` program reads them.

## Files it writes outside its own folder

Only these, and only when you ask, apart from the SQLite side files described under [What it reads](#what-it-reads):

- **Show real Claude limits** adds a statusline command to the `settings.json` of the Claude Code folder whose button you click: the default folder, or any other Claude Code folder Usage Harbor lists. Only that folder's file changes. It backs the file up first to `settings.json.usage-harbor-backup`, and **Undo** puts back the statusline you had. The script it adds lives in Usage Harbor's own folder and makes no network calls.
- **Session spend warning** adds marked `PostToolUse` and `PostToolUseFailure` hooks to the `settings.json` of the Claude Code folder you pick. Only that folder's file changes. Before the first change it copies the whole file, `env` values included, to `settings.json.usage-harbor-spend-warning-backup` and keeps that copy until you turn the warning off. Turning it off removes its hooks and that copy and keeps your other hooks. It shows warnings in the statusline when it refreshes. After a tool runs it also tells Claude once per session for each warning amount, on its next turn. You do not see that notice. If no tool runs and the statusline does not refresh, it cannot warn. It reads the selected settings file to confirm the installed hook before storing a cost. Apart from that backup it does not store the settings contents, and it never stores tool input or output. Uses the last known cost, so it can warn late. It never stops a session. Off by default and opt-in.
- **Copy the session file first** copies one session file into another Claude Code, Codex or Gemini CLI folder, as described above. For Gemini CLI it can also make the project's folder under `tmp` there, with its `chats` folder and `.project_root` file.
- **Choose folder** under Local folder sync writes one snapshot file into the folder you pick and updates it, as listed under [Opt-in and off by default](#opt-in-and-off-by-default).
- **Export CSV** saves a file where you choose.
- **Save weekly digest** saves aggregate totals to the file you choose. Each digest covers the last completed local ISO week, Monday through Sunday, and the CLI saves it in its current folder with that week in its filename. With **Save a digest every Monday** on, it saves a Markdown digest in the folder you choose on the first app start after Monday, after a successful import, and never changes or removes a file already there. When another file has the digest's name, the digest is saved next to it with a number, such as `(2)`. Failed imports are retried while the app is open. An interrupted save can leave an empty or incomplete file. The next attempt saves beside it. The digest includes the exact server labels you entered. It does not include SSH key paths, mirror IDs, prompts, project paths or session IDs.
- **Update and restart** downloads the new installer into a temp folder named `usage-harbor-update-…`, and deletes it when the update is done or fails. On a Mac it also copies the new app into a hidden `.usage-harbor-update-…` folder beside the installed one, then swaps the two once Usage Harbor has quit. Leftovers from an update that was cut off are deleted at the next start once they are an hour old.

## What it keeps

Usage Harbor keeps its data in the operating system's app data folder, or in `USAGE_HARBOR_HOME` when that is set: `~/Library/Application Support/Usage Harbor` on macOS, `%APPDATA%\Usage Harbor` on Windows and `~/.config/Usage Harbor` on Linux. **Show folder** in **Sources and settings** opens it.

- For each call: time, tool, model, provider, token counts (input, cache reads, cache writes, output, reasoning), the tool's own cost when it records one, the price worked out from the list, the folder name (not the full path), branch, session id, the app that started the session, and whether a subagent made the call.
- The organization or account id a call was billed to, when the log names one, is kept only as the first 16 characters of its SHA-256 hash. The raw id never reaches the database.
- Per account: the hashed id, folder label, organization name and type, seat tier, role and email. The email comes from `.claude.json` or from the Codex check. It shows only in **Sources and settings**, never in the overview, the menu bar or a notification. For each Claude Code folder the window also gets one hash of its organization id and email, so the **Continue in another folder** card can tell two folders on one account apart. It is a one-way hash. Anthropic names a personal organization after its email, so an organization name that holds an email is stored as Personal.
- Session spend warnings keep a `spend-warning` folder in the app data folder. While the warning is on it holds the amount you set, the path of the settings file and a hash of it, the path of the `spend-warning` folder, the paths of the app and script its hook runs, and the small scripts that run the hook. It also holds a random id for this turn-on (`generation`), whether turning it on created the settings file (`created`), the path of the settings backup (`backup`), and a SHA-256 hash of the settings text as Usage Harbor last wrote it (`wrote`), so turning it off can tell whether you changed the file since. Turning it off removes those. For each session it also keeps the last known cost and its time in a file named by a hash of the session id, and empty marker files that note when Claude still has to be told and when it was told. Their names carry the same hash, and the name of the marker for a told session also carries the warning amount. Each time you turn the warning on, it starts a new set of readings and markers. Turning it off moves the folder's sets to `retired-` folders, even if the saved warning is damaged. Usage Harbor prunes readings older than 30 days and expired notice markers in batches when the app starts and when the active set receives new readings. **Delete readings** in **Session spend warning** clears the selected folder's current and retired readings and notice markers. An enabled warning can collect new readings after you clear them.
- Limit readings: the percent used, when the window resets, where the reading came from, when it was seen and which account it belongs to. From the Codex check it also keeps how many banked resets you have, their type and when each expires.
- With **Save a digest every Monday** on, the folder, week and file name of the last digest it saved, in `weekly-digest.json`, so it saves each week once.
- Where it stopped reading each log file, under that file's path, so it never reads the same lines twice. Folders you add are kept in its settings the same way.
- For relay calls, the last four characters of the API key, to tell keys apart. The key itself is never stored.
- For each server you add: its host name as you typed it, when it last synced and the result, and the copied logs and databases in `remote/<host>`. These whole-file copies, including database `-wal` and `-shm` companions, can hold prompts, answers and tool output the tool saved on the server. These copies stay on this computer, and **Remove** deletes them. See the [server copy table](#files-copied-from-servers).
- The app's own errors, in `error.log` and one older file, `error.old.log`, for a bug report you choose to write. Each line has the time, the app version, the part of the app that failed, the error and where in the app's code it happened. Each file holds up to 256 KB and only your user account can read it on macOS and Linux. The app writes from a list of what may be there and leaves the rest out. Your home folder becomes `~`. In a path only the names of known system, tool and app folders and the app's own files stay. Every other folder becomes `(folder)`, and any other file keeps only its ending, such as `(file).json`. Email addresses, keys, tokens, IP addresses, web addresses the app does not use itself, the names of servers you added, text an error quotes from a file and what a server printed are left out. An error the app did not expect is written without its message, unless the system wrote it, such as a missing file. The plain words of other errors stay, so read the file before you attach it anywhere. It never leaves this computer on its own. **Show error log** in **Sources and settings** shows it in its folder, and **Delete error log** deletes both files.
- An OpenAI Admin key, only if you enter one, in `secrets.json`, readable only by your user account on macOS and Linux.

Database records stay on this machine unless you export them or choose a local sync folder. If you turn on phone view, devices with the session link can read limits and derived daily and monthly tool totals on the private network you select. **Export CSV** saves every stored call to a file you pick, without email, organization or seat details. **Export summary** copies or saves an anonymized Markdown or JSON summary containing aggregate totals only (no prompts, file paths, session IDs, emails or keys).

## Every network request

By default, Usage Harbor sends two requests. The price list goes at most once a day. The release check goes when the app starts, every hour, when the computer wakes and when you open the window, at most once in 10 minutes. Both are on by default and both can be turned off.

| Request | Where it goes | What it sends | Setting |
| --- | --- | --- | --- |
| Price list | `raw.githubusercontent.com`, the LiteLLM `model_prices_and_context_window.json` file | A plain download. Nothing about your usage. | **Update daily** under Prices in **Sources and settings** |
| Release check | `api.github.com/repos/Arittra-Bag/UsageHarbor/releases/latest` | A plain request with the user agent `UsageHarbor`. Nothing about your usage. It shows a notice, a menu item and one notification per version. It downloads and installs nothing by itself. | **Check for updates** under General in **Sources and settings** |
| Update and restart | `github.com/Arittra-Bag/UsageHarbor/releases/download/`, the release on offer, which GitHub serves from its own file host | Two plain downloads with the user agent `UsageHarbor`: the installer for your computer and the release's `SHA256SUMS.txt`. Nothing about your usage. Only when you click **Update and restart**. A file whose checksum does not match is deleted and nothing is installed. | None. It runs only on your click. Where it is not offered, **Download** opens the installer in your browser, except for Scoop copies. Scoop copies show `Update with scoop update usage-harbor` and do not offer the built-in update. |

Optional features can reach the network after you set them up.

| Feature | Where it goes | What it sends | Setting |
| --- | --- | --- | --- |
| Phone view | No outbound request. Listens on one local network IPv4 address. | Limits and daily and monthly tool totals to clients holding the session link. | **Phone view on this network** in **Sources and settings**, off by default. |
| Server view (`serve`) | No outbound request. Listens on `127.0.0.1` for use through your own SSH tunnel. With `--lan` it listens on one private IPv4 address and uses unencrypted HTTP. | Limits and daily and monthly tool totals to clients holding the token link. The link is printed and may be kept by the terminal or service journal. | Run `serve` from a release checkout. |
| Relay | `api.openai.com` or `api.anthropic.com` | The calls your own tools send through it, with their own keys. It listens on 127.0.0.1 only and makes no request of its own. Nothing goes through it until you point a tool's base URL at it. | **Relay on** under Local relay in **Budgets** |
| OpenAI report | `api.openai.com` | Your OpenAI Admin key, to read your organization's usage and cost for the last seven days. | **Match your OpenAI bill** in **Sources and settings**, or `OPENAI_ADMIN_KEY` |
| Codex check | None from Usage Harbor. It starts your own `codex app-server` and talks to it over a local pipe. Codex may contact OpenAI with its own login to answer. | Nothing. Codex gets the app's environment without `OPENAI_ADMIN_KEY`. | **Codex check** in **Sources and settings**, off by default |
| Provider status | `status.claude.com` and `www.githubstatus.com` | A plain request with the user agent `UsageHarbor` at most every 15 minutes per service. Nothing about your usage is sent. Only the relevant service component status is used. | **Check provider status** under General in **Sources and settings**, off by default |
| Remote servers | None from Usage Harbor. It starts your own `ssh`, which connects to the server you added and to no other host, apart from a jump host your own ssh config names. | The fixed command described under [Remote servers over SSH](#remote-servers-over-ssh). Nothing about your usage on this computer. | **Test connection** under Remote servers in **Sources and settings** adds a server once it works. **Remove** stops it. |

The Codex check looks for `codex` on your `PATH` and in `/opt/homebrew/bin`, `/usr/local/bin` and `~/.local/bin`. It runs when you turn it on, when you click **Check now**, and while the window is open. Auto checks every 5 minutes at 90% used, every 15 minutes after recent use or the first alert level, and every 60 minutes otherwise. On battery, Auto checks no more often than every 15 minutes. You can instead choose every 15 minutes or every hour. Manual checks and re-enabling also wait at least 5 minutes after a check starts, or 15 minutes on battery. Added Codex folders have separate **Check limits** controls, off by default. Each enabled folder starts Codex with that folder as its home and runs on the same schedule. **Stop checks** revokes that folder's permission and stops a check in progress. If the selected directory is replaced, checks stop until you enable them again. The app does not read the login file, but enabling checks authorizes the account currently signed in to that folder. Codex may use its login and contact its service. The first successful check records a hashed account ID. If the login changes, stop checks and enable them again. Codex may use the new login before it returns the changed account ID. The app discards that result and stops further checks until they are re-enabled. A log without an account ID stays associated with its folder rather than a checked account and does not trigger account alerts.

The window itself cannot make network requests. Its content policy blocks every connection, and the spellchecker is off so it never downloads dictionaries.

A source link on **Suggestions** opens that vendor's docs page in your browser, and only when you click it. The app opens only the pages in its own role table.

## Opt-in and off by default

| Feature | Setting | What it does |
| --- | --- | --- |
| Session spend warning | **Session spend warning** in **Sources and settings** | Adds an optional per-folder hook and requires the statusline bridge |
| Statusline bridge | **Show real Claude limits** in **Sources and settings**, also offered unticked on first launch | Edits Claude Code's `settings.json` as described above |
| Codex check | **Codex check** in **Sources and settings** | Starts your own Codex for plan limits |
| OpenAI report | **Match your OpenAI bill** in **Sources and settings** | Sends your Admin key to `api.openai.com` |
| Provider status | **Check provider status** in **Sources and settings** | Checks the Claude Code and GitHub Copilot service components for incidents |
| Session copy | **Copy the session file first** on the **Continue in another folder** card | Copies one session file |
| Extra folders | **Add folder** in **Sources and settings** | Reads one more folder |
| Remote servers | **Test connection** in **Sources and settings** | Runs your own `ssh` to that server and copies its usage logs and supported session databases to this computer |
| Local folder sync | **Choose folder** under Local folder sync in **Sources and settings** | Writes one aggregate 30-day JSON snapshot (`usage-harbor-<hash>.json`) into the folder you pick and reads peer snapshots in that folder. The snapshot holds this computer's name as its label, a hashed device id, when it was written, its 30-day cost, call and token totals, and cost and calls by tool and by day. Anyone who can read the folder sees them. It holds no prompts, paths, session IDs or emails. |

## What it never does

- It never reads a login, as listed above.
- It never sends telemetry, crash reports or analytics. There is no account. The fit survey link only opens a GitHub form in your browser, and the app sends nothing.
- It never spends tokens. It does not call a model. The project plans and **Suggestions** are arithmetic on your own history. The **Resource Planner** is arithmetic on your own history, the numbers you type and the price list. The Codex check asks Codex for limits only and starts no session. The relay only forwards calls your tools already make.
- It never runs a coding agent for you. **Continue in another folder** gives you a command, and you run it yourself.
- It never downloads or installs an update by itself. **Update and restart** does both only when you click it, on Windows outside Microsoft Store and Scoop installations and on a Mac where the app sits in a folder you can write to, such as Applications. On Linux and in Microsoft Store and Scoop copies, updates stay with `apt-get`, the Store and `scoop update usage-harbor`, respectively.

## This website

The website at [usage-harbor.vercel.app](https://usage-harbor.vercel.app/) is separate from the app. It loads [Vercel Web Analytics](https://vercel.com/docs/analytics/privacy-policy) and [Vercel Speed Insights](https://vercel.com/docs/speed-insights/privacy-policy) to count page views and measure how fast pages load. Per Vercel's docs:

- They set no third-party cookies. A visitor is counted by a hash of the request, and that hash is dropped after 24 hours.
- Each record holds the page path, referrer, country (Web Analytics may add region and city), browser, operating system and device type. Speed Insights adds page load timings (Web Vitals) and network speed.
- The data is shown only as totals. It is not tied to a person or an IP address.

The site never sees your usage logs. The app never calls Vercel and sends no telemetry. Its own requests are listed in [Every network request](#every-network-request).
