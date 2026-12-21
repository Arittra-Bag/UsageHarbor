<p align="center">
  <img src="docs/assets/hero.jpg" width="100%" alt="Usage Harbor. See which account has room left.">
</p>

<h1 align="center">Usage Harbor</h1>

<p align="center">
  <b>See how much of each AI coding plan you have left, what your tools cost, and what the next run will cost before you start it.</b><br>
  A free, open source desktop app for macOS, Windows and Linux. It reads the usage logs 45 AI coding tools already keep, and never opens a login file.
</p>

<p align="center">
  <a href="https://github.com/Arittra-Bag/UsageHarbor/releases/latest"><img src="https://img.shields.io/github/v/release/Arittra-Bag/UsageHarbor?label=release&color=1F4A37" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Arittra-Bag/UsageHarbor?color=1C2621" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-526058" alt="macOS, Windows and Linux">
  <a href="https://github.com/Arittra-Bag/UsageHarbor/actions/workflows/installers.yml"><img src="https://img.shields.io/github/actions/workflow/status/Arittra-Bag/UsageHarbor/installers.yml?branch=main&label=installer%20builds" alt="Installer builds"></a>
</p>

<p align="center">
  <a href="https://usage-harbor.vercel.app/#install"><b>Download</b></a>
  ·
  <a href="https://usage-harbor.vercel.app">Site</a>
  ·
  <a href="https://github.com/Arittra-Bag/UsageHarbor/releases/latest">Release notes</a>
  ·
  <a href="https://github.com/Arittra-Bag/UsageHarbor/releases">All releases</a>
</p>

<br>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.png">
    <img src="docs/images/overview-light.png" width="100%" alt="The Usage Harbor overview with made-up sample data: $427.17 in the last 30 days at API prices, a plan value of 2.5 times, a 7 day forecast, and plan limits for three Claude Code accounts, Codex and Copilot CLI. The work account has used 92% of its 5 hour limit">
  </picture>
</p>
<p align="center"><sub>Every picture here runs on made-up sample data and follows your light or dark setting.</sub></p>

## Your first minute

1. **It finds your tools and accounts.** The first screen lists the tools it found on this computer. **Accounts** in **Sources and settings** offers the other Claude Code, Codex and Gemini CLI folders it finds, like `~/.claude-work`. **Add folder** adds any it did not find.
2. **It shows your plan limits, one row per account.** Each limit says when it resets and, at your current pace, when you would reach 100%.
3. **It warns you before the wall.** A notification comes when a limit passes 80% and again at 95%. You can pick other marks.
4. **It shows what drives your cost.** You see spend by tool, model, project and session at public API prices, and which few models make up 80% of it.
5. **It stays out of the way.** On macOS and Windows, closing the window keeps it running in the menu bar or tray. On Linux, closing the window quits the app.

There is no account, no key to paste and no telemetry. Your usage stays on your computer unless you turn on phone view or local folder sync. [docs/privacy.md](docs/privacy.md) lists every file it reads and every request it can make.

## What you get

| Feature | What it does |
| --- | --- |
| **Plan limits per account** | Claude Code, Codex and Copilot limits, one row per account, marked **Live**, **Snapshot** or **Estimated** with their source and age. A line of daily peaks covers the last 14 days. |
| **Alerts** | Notifications at the levels you pick, once per window and level. A **Run-out warning**, on by default, tells you once when your pace would use up a limit before it resets. Choose Off, Auto or Early. |
| **Continue in another folder** | When an account runs low, copies your latest Claude Code, Codex or Gemini CLI session to another account's folder and gives you the command to resume it there. |
| **What used this window** | Splits the current limit window by session, project and model, and lists costly cache misses. Tools without a limit reading use the last 5 hours. |
| **Active now** | Sessions active in the last 15 minutes. Click any session to see main agent and subagent spend, its models and its recent calls. |
| **Activity** | Every session with its cost, a calendar, your busiest hours, and **Context used**, an estimate of how full the model's context window was. |
| **Project plans** | Click a project for its plan headroom, runway, model mix, subagent use, cache waste and branch costs over the last 30 days. Git worktrees count toward their main repository. |
| **Suggestions** | Plans your next Claude Code, Codex or Copilot CLI session: which account has room, which model fits each kind of work, and whether subagents are worth it, with links to the vendor's docs and a prompt you can copy. |
| **Price comparison** | What your past calls would have cost on other models. Add any model from the price list. |
| **Resource Planner** | Works out what a run will cost before you start it. See [below](#plan-a-run-before-you-start-it). |
| **Plan value** | What your last 30 days would have cost at API prices, divided by what you pay for your plans, which you enter in **Budgets**. |
| **Session spend warning** | An optional line in Claude Code's statusline once a session passes an amount you choose. It never stops a session. |
| **Remote servers** | Brings in usage from servers you reach over SSH, or [serves a page](#view-usage-on-a-server) from the server itself. |
| **Daily limits** | A [local relay](#optional-hard-daily-limits-with-the-relay) that refuses an app's API calls once it has spent its limit over a rolling 24 hours. Only for apps that use an API key. |
| **Exports and digests** | CSV of every call, an anonymized Markdown or JSON summary, a weekly digest, and totals shared between your computers through a synced folder you pick. |
| **Phone view** | Limits and totals on your phone, over a private network you choose. Off by default. |
| **Menu bar and tray** | On macOS the menu bar can show today's spend, your fullest limit, both or neither. On Windows, hover over the tray icon for today's spend. Both menus list your limits and have a relay switch. Linux has no tray icon. |

### Plan a run before you start it

The **Resource Planner** page estimates a run from your own history and public API prices. It calls no model and spends no tokens. Every figure is an estimate and is never added to your recorded spend.

- **Cost estimate** opens filled in from your usual session. Pick a model and a number of calls to see a low, middle and high cost.
- **Check before a run** compares the high cost, or your usual session's real cost if that is more, with what is left of an app's daily limit and answers **Fits**, **May not fit** or **Unknown**, with the reason. Plans do not publish their size in dollars, so for a plan it shows the limit reading instead.
- **Workload forecast** covers a run with several stages, subagents and retries.
- **What if** shows what your past calls would have cost with more or less input read from the cache, or with less input per call.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/planner-dark.png">
    <img src="docs/images/planner-light.png" width="100%" alt="Resource Planner with made-up sample data: 48 calls to one model estimated at $3.59 low, $3.81 middle and $4.78 high, and Check before a run answering Fits, because the run is within the $12.87 left of an app's $15.00 daily limit">
  </picture>
</p>

### Know what to use next

**Suggestions** reads your last 30 days and each account's limits, then plans your next session.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/suggestions-dark.png">
    <img src="docs/images/suggestions-light.png" width="100%" alt="Suggestions with made-up sample data: the Claude Code card plans for the account with the most room, shows the room left in three accounts, and lists a model for each kind of work with prices and source links">
  </picture>
</p>

## Install

### One line, no prompt

Paste one line into a terminal. It downloads the latest release from GitHub, checks it against the release's `SHA256SUMS.txt`, installs it, and on macOS and Windows opens it. Run the same line again to update. Your settings and history are kept.

macOS, Ubuntu and Debian:

```sh
curl -fsSL https://usage-harbor.vercel.app/install.sh | sh
```

Windows PowerShell:

```powershell
irm https://usage-harbor.vercel.app/install.ps1 | iex
```

You can read each script first: [install.sh](site/install.sh) and [install.ps1](site/install.ps1). On Ubuntu and Debian the script runs `sudo apt-get install`, which may ask for your password.

### Download in a browser

Pick an installer on the [download page](https://usage-harbor.vercel.app/#install) or from [GitHub Releases](https://github.com/Arittra-Bag/UsageHarbor/releases). You do not need Homebrew, Node.js or Python.

| Platform | Installer | Architecture |
| --- | --- | --- |
| macOS | Disk image (.dmg) | Apple Silicon and Intel |
| Windows | NSIS setup (.exe) | Arm64 and x64 |
| Ubuntu 22.04 or later, Debian 12 | Debian package (.deb) | Arm64 and amd64 |

### First launch

This applies to an installer you downloaded in a browser. The one line install skips it.

The installers are not yet signed by Apple or Microsoft, so each system asks once. Check the file against `SHA256SUMS.txt` from the release first.

- **macOS**: drag Usage Harbor to Applications and open it. macOS blocks it once. Open **System Settings → Privacy & Security**, click **Open Anyway**, then **Open**, and enter your password if asked. On macOS 15 and later, right-click → Open no longer skips this. The disk image window shows the same steps. [Apple guide](https://support.apple.com/en-us/102445)
- **Windows**: if SmartScreen shows "Windows protected your PC", click **More info**, then **Run anyway**.
- **Ubuntu and Debian**: no extra step.

### Updates

The app checks for a new release when it starts or its window opens, every hour and on wake, and shows a notice. On macOS and Windows, **Update and restart** downloads the installer, checks its checksum and installs it. On Linux, download the new package or run the one line install again. **Check for updates** in **Sources and settings** turns the check off. If macOS says Usage Harbor was prevented from modifying apps, allow it under **Privacy & Security → App Management**, or run the one line install again.

<a name="upgrading-from-220"></a>Coming from 2.2.0 or earlier, keep your original logs in place until the first start is done. Usage Harbor reads the affected ones again to repair worktree project names. Your history, prices, limits, folders and settings carry over.

<details>
<summary><b>Package managers and the Microsoft Store</b></summary>
<br>

None of these is published yet. The repository holds prepared npm, Scoop, winget and Homebrew manifests under `packaging/`. The npm package is the CLI. The others install the desktop app. Before submitting one, run `node scripts/fill-manifests.cjs <version> <path-to-SHA256SUMS.txt>` from the checkout of that version, with the checksums of its release. The Scoop manifest extracts the Windows app without running its installer, and that path has not been verified on Windows. The packages include the [third-party notices](THIRD_PARTY_NOTICES.md).

<a name="microsoft-store-package"></a>**Microsoft Store.** CI also builds Store packages (`UsageHarbor-<version>-Windows-Store-<arch>.appx`, x64 and Arm64). To submit them:

1. Create a free individual account at [storedeveloper.microsoft.com](https://storedeveloper.microsoft.com) and reserve the app name in Partner Center.
2. Copy **Package/Identity/Name**, **Package/Identity/Publisher** and **Package/Properties/PublisherDisplayName** from the app's **Product identity** page into the repository variables `MSIX_IDENTITY_NAME`, `MSIX_PUBLISHER` and `MSIX_PUBLISHER_DISPLAY_NAME`.
3. Run the **Installer builds** workflow, download the `usage-harbor-windows-store` artifact and upload both packages in a Partner Center submission.

Without those variables the packages use a placeholder identity, which the Store rejects.

</details>

## What it reads

35 sources cover 45 tools. Each source reads model and token counts, and the folder, branch and session where the tool records them. [docs/privacy.md](docs/privacy.md) lists every path on every system.

<details>
<summary><b>Every source, where it reads and how often</b></summary>

The table shows the main folder on macOS and Linux. Antigravity's IDE and CLI count as one tool with Antigravity.

| Source | Tools | Where it reads |
| --- | --- | --- |
| Claude Code | Claude Code | `~/.claude/projects`, and `projects` in each folder in `CLAUDE_CONFIG_DIR` |
| Codex | Codex | `sessions` and `archived_sessions` in `~/.codex` or `CODEX_HOME`, plain or `.zst` |
| OpenCode | OpenCode | `opencode.db` in `~/.local/share/opencode` |
| Gemini CLI | Gemini CLI | `~/.gemini/tmp` |
| Copilot CLI | Copilot CLI | `~/.copilot/session-state` and `session-store.db` |
| Copilot Chat | Copilot Chat in VS Code | `chatSessions` in VS Code's `workspaceStorage` |
| Cline | Cline, Cline CLI, Roo Code, Kilo Code, Zoo Code | Task logs in the `globalStorage` of VS Code, VS Code Insiders, VSCodium, Cursor and Windsurf, and `~/.cline/data/sessions` |
| Qwen Code | Qwen Code | `~/.qwen/projects` |
| Pi | Pi, OMP, Prime Agent, Senpi, Kimchi, gajae-code | `agent/sessions` in `~/.pi` and `~/.omp`, and the sessions folder of each fork |
| OpenClaw | OpenClaw | `~/.openclaw/agents` |
| DeepSeek Harness | DeepSeek Harness | `~/.dsh/sessions` |
| Kilo CLI | Kilo CLI | `kilo.db` in `~/.local/share/kilo` |
| Zed | Zed | `threads.db` in Zed's data folder |
| Antigravity | Antigravity, Antigravity IDE, Antigravity CLI | `conversations` under `~/.gemini/antigravity` |
| Grok Build | Grok Build | `~/.grok/sessions` |
| OpenClaude | OpenClaude | `~/.openclaude/projects` |
| Amp | Amp | `~/.local/share/amp/threads` |
| Kimi | Kimi Code, Kimi CLI | `~/.kimi-code/sessions` and `~/.kimi/sessions` |
| Mux | Mux (now Xum) | `~/.xum/sessions` and `~/.mux/sessions` |
| Forge | Forge | `.forge.db` in `~/forge` or `~/.forge` |
| Codebuff | Codebuff | `~/.config/manicode/projects` |
| Command Code | Command Code | `~/.commandcode/projects` |
| ZCode | ZCode | `~/.zcode/cli/db/db.sqlite` |
| Devin CLI | Devin CLI | `sessions.db` in `~/.local/share/devin/cli` |
| Augment | Augment | `~/.augment/sessions` |
| MiMo Code | MiMo Code | `mimocode.db` in `~/.local/share/mimocode` |
| Jcode | Jcode | `~/.jcode/sessions` |
| Muse Code | Muse Code | `~/.local/share/muse/sessions` |
| IBM Bob | IBM Bob | Task logs in IBM Bob's `globalStorage` |
| Hermes | Hermes | `state.db` in `~/.hermes` |
| Goose | Goose | `sessions.db` in Goose's data folder |
| Crush | Crush | `crush.db` in each project Crush lists in its `projects.json` |
| Droid | Droid | `~/.factory/sessions` |
| Mistral Vibe | Mistral Vibe | `~/.vibe/logs/session` |
| fx | fx | `~/.fx/sessions` |

On macOS and Windows, Usage Harbor watches these folders and reads changed files within about 20 seconds, with a full check every 10 minutes. On Linux it checks every file every 20 seconds. Only new or changed data is read, in a background thread. The numbers stay in Usage Harbor's own database after Claude Code deletes its logs, which it does after 30 days by default. Each source can be turned off in **Sources and settings**.

A call seen twice, for example by the relay and in a Claude Code log, is counted once by its message or response id.

</details>

## Plan limits and accounts

Each limit says where its reading came from and how old it is:

- **Logs**: Codex and Copilot CLI write their limits to their own session logs, so these need no setup.
- **Cached by Claude Code**: Claude Code keeps its last usage answer in `.claude.json`. For limits, Usage Harbor keeps only that answer from the file, every 5 minutes.
- **Claude app**: the newest sample from the short history the Claude desktop app keeps.
- **Statusline** and **Codex check**: two opt-in ways to get fresher readings, below.

The newest reading wins, but one with a reset time comes before one without. When a reading is more than 15 minutes old and the tool has logged calls since, the limit is marked **Snapshot**, because more has been used by now. Any other current reading is marked **Live**. When Claude has no reading at all, Usage Harbor estimates the 5 hour window from your activity and marks it **Estimated**. An estimate has no percent and a Claude app reading has no reset time, so neither can set off an alert.

<details>
<summary><a name="show-real-claude-limits-opt-in"></a><b>Show real Claude limits (opt-in)</b></summary>
<br>

Claude Code gives its real 5 hour and weekly limits to its statusline command. **Show real Claude limits** in **Sources and settings** adds a small script there, one click per Claude Code folder. First launch offers it for the default folder, unticked.

Your own statusline keeps running and prints first. The script adds one line with today's spend and that account's limits. It needs nothing installed and makes no network calls. When the app is closed it prints only your limits. Usage Harbor backs up `settings.json` to `settings.json.usage-harbor-backup` first, and **Undo** puts back the exact statusline you had.

With the script on, **Session spend warning** can also warn you there once a session passes an amount you set. It uses the last known cost, so it can warn late, and it never stops a session. It also adds a hook that tells Claude once per session, which you do not see. Set an amount for that folder under **Session spend warning** in **Sources and settings**.

</details>

<details>
<summary><a name="codex-check-opt-in"></a><b>Codex check (opt-in)</b></summary>
<br>

**Codex check** in **Sources and settings** starts your own `codex app-server` while the window is open, asks it for your plan limits, banked resets, account and workspace, and stops it. **Check frequency** is Auto (5 to 60 minutes, faster near the limit), every 15 minutes or every hour. Codex answers with its own login. Usage Harbor never reads that login and never passes Codex the OpenAI Admin key.

Another Codex folder has its own **Check limits** and **Stop checks** buttons under **Accounts**. Turning it on covers the account signed in there at that moment. If you sign in with another account, stop the checks and turn them on again, because Codex may use the new login before the change is noticed. A folder whose logs name no account stays marked as unknown and sets off no account alerts.

</details>

<details>
<summary><a name="accounts-and-switching"></a><b>Accounts and switching</b></summary>
<br>

Usage Harbor looks in your home folder for other Claude Code, Codex and Gemini CLI folders, such as `~/.claude-work`, `~/.codex-personal` or `~/.gemini-work`, and offers each one. For Claude Code it shows the organization, seat, role and email from that folder's `.claude.json`. The email shows only in **Sources and settings**. For Gemini CLI, the folder is the one you set `GEMINI_CLI_HOME` to.

When it has found two or more folders for one tool, the overview shows **Continue in another folder**. It stays collapsed until you open it or a Claude Code or Codex account passes your first alert mark.

- The folder with the most room comes first. If every other folder is past your first alert mark too, it says so.
- A Claude Code folder signed in to the same organization and email is not offered, because it shares the same limits.
- It warns you when the move crosses between a work and a personal account, or between organizations, or when it cannot tell the accounts apart.
- **Copy to &lt;folder&gt;** copies that one session file and never overwrites one. When you move back, it adds only the turns made since. If both copies gained turns, it copies nothing and says so.
- It gives you the resume command for macOS and Linux or for Windows. You run it yourself, from the project's folder.

Gemini CLI has no limit reading, so its card starts from the default folder and does not open by itself. If you set `GEMINI_FORCE_ENCRYPTED_FILE_STORAGE=true`, Gemini CLI keeps one login for every folder, so switching folders does not switch accounts. Copilot CLI is not offered, because it could not be checked that each `COPILOT_HOME` keeps its own login.

</details>

<details>
<summary><a name="remote-servers-over-ssh"></a><b>Remote servers over SSH</b></summary>
<br>

**Remote servers** in **Sources and settings** brings usage from a server into the app. Type the host the way you do in a terminal, like `myserver` from `~/.ssh/config` or `user@host`, choose a key file if you use `ssh -i`, and click **Test connection**. The server is added once the test works. If it fails, the app shows the steps to fix it.

**What it needs**

- `ssh myserver`, or `ssh -i <key file> myserver`, must already log in from a terminal without asking for a password. A key with a passphrase needs your ssh agent. If the server is new to this computer, connect once in a terminal first.
- A port other than 22 needs a `Host` entry with `Port` in `~/.ssh/config`. If your ssh agent is set only in your shell, add `IdentityAgent` there too.
- The server needs `find`, `tar` and `cksum`. macOS and most Linux systems have them. BusyBox systems such as Alpine need GNU tar and findutils. Nothing is installed or written on the server.

**How often it syncs.** **Auto** syncs a server again 5 minutes after it copied files, or 30 minutes after a quiet or failed sync. You can also pick every 5 minutes, every 30 minutes, every hour or **Only when I click Sync now**.

**What is copied.** Usage logs and session databases, kept whole in `remote/<host>` in the app's data folder. They can hold the prompts and answers the tool saved. **Remove** deletes them. The [file list and exclusions](docs/privacy.md#files-copied-from-servers) have the details.

When a server's Codex logs hold current limit readings, **Plan limits** shows them under the server's name, and they can set off their own alerts.

</details>

## Understand the numbers

- **Cost** is what the tokens cost at public API prices. On a subscription it is the value you got, not a bill. When a tool records its own cost, that figure is used instead.
- **Prices** come from the [LiteLLM price list](https://github.com/BerriAI/litellm) (MIT), bundled with the app and refreshed daily from GitHub. **Update daily** turns the refresh off. Your own prices in **Sources and settings** win over the list, and models without a price are listed there.
- **What is counted:** uncached input, cache reads, 5 minute and 1 hour cache writes, output including reasoning, long prompt tiers, fast mode and US-only inference.

<details>
<summary><b>Limits, forecasts, project plans and suggestions</b></summary>
<br>

- **Plan limits** name the closest known limit first, and the earliest projected run-out when it is a different one. With **Check provider status** on, a banner shows when Claude Code or GitHub Copilot, used this week, reports an outage.
- **What used this window** follows the current window of Claude Code, Codex, Copilot CLI or another tool you just used. A costly cache miss sends the whole conversation again at the full input price. A Claude app reading has no reset time, so the card then uses the 5 hour block estimated from your activity and says so.
- **Next 7 days** estimates spend from the previous 56 full days. Actual spend can still fall outside the range. When the range is too wide to help, the card calls it a rough guess.
- **By model** marks the models that make up 80% of cost. **By project** says how many projects drive most of it, with a Gini score for how concentrated it is. **Prompt cache** shows the share of input served from cache and what that saved.
- **Suggestions** uses your middle session by cost from the last 14 days as the usual one. With several accounts it plans for the one with the most room, and **Plan for** picks another. Once a limit reaches your first alert mark, it leads with that limit and points to another folder, a cheaper model or the reset. Model advice comes from a small table that links each vendor page and the day it was checked, with that exact model's list price.
- **Advice level** in **Sources and settings** (Off, Fewer, Balanced or More) sets how readily it flags tiny outputs from expensive models and low cache reuse.

</details>

## Privacy and security

[docs/privacy.md](docs/privacy.md) lists every file Usage Harbor reads, everything it keeps and every request it can make. In short:

- Logs and databases are opened read only. The usage ledger stores token counts, model, time, folder name, branch and session id. It never stores prompts, answers, tool output or full keys. The relay keeps a key's last four characters to tell keys apart.
- No account, no telemetry and no keychain prompts. It never opens a tool's `auth.json` or other login file. A key that sits inside `.claude.json` is dropped in memory.
- By default, two requests go out on their own: the daily price list from GitHub, and a check of the latest release when the app starts or its window opens, every hour and when the computer wakes. **Update daily** and **Check for updates** turn them off.
- Everything else that uses the network is off until you turn it on: phone view, remote servers, provider status, the Codex check and the OpenAI Admin key.
- Phone view is an unencrypted page on a private network you choose. Anyone on that network with the link can read your limits and totals, so use it only on a network you trust.
- The relay listens on 127.0.0.1 only, refuses browsers, and sends nothing until you point an app at it. Do not expose its port on a network or through a tunnel.
- The app keeps a small log of its own errors on your computer and never sends it. **Sources and settings** can show it or delete it. Read it before you attach it to a bug report.
- App data lives in the operating system's app data folder. **Show folder** in **Sources and settings** opens it, and **Export CSV** saves every call.

## Optional: hard daily limits with the relay

Logs show spend after the fact. To stop an app that uses an API key, route it through the local relay. It forwards the app's own key to OpenAI or Anthropic, records the call, and answers 429 once the app has spent its limit over a rolling 24 hours.

<details>
<summary><b>Set up the relay</b></summary>
<br>

```sh
export OPENAI_BASE_URL=http://127.0.0.1:8766/v1
export ANTHROPIC_BASE_URL=http://127.0.0.1:8766/anthropic
```

Windows PowerShell uses `$env:OPENAI_BASE_URL` and `$env:ANTHROPIC_BASE_URL`. Keep your API key where it is. After an app's first call, set its limit in **Budgets**. Keep Usage Harbor running, because the relay stops when it quits. Codex, Claude Code, OpenCode, the OpenAI and Anthropic SDKs and LiteLLM are recognized from their User-Agent. Any other app can name itself with an `x-usage-harbor-client` header.

Codex with an API key reads providers from `~/.codex/config.toml`. Keep `supports_websockets = false`, because the relay speaks HTTP and server-sent events.

```toml
model_provider = "usage-harbor"

[model_providers.usage-harbor]
name = "Usage Harbor"
base_url = "http://127.0.0.1:8766/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"
supports_websockets = false
```

- Codex signed in with ChatGPT and Claude Code signed in with a Claude plan need no relay. If you route them anyway, each call still counts once.
- The relay meters Responses, Chat Completions, Embeddings and Anthropic Messages, streaming included. Other calls under `/v1` and `/anthropic/v1` pass through unmetered. Streaming Chat Completions needs `stream_options.include_usage` for token counts.
- A refused call gets HTTP 429 in the provider's own error format with `x-should-retry: false`, so the SDKs do not retry. A call already running can finish past the limit, and only priced calls count toward it.
- Turning off **Relay on**, in **Budgets**, the menu bar or the tray, refuses every metered call at once. Unmetered calls still pass.

<a name="upgrading-from-103"></a>**Upgrading from 1.0.3.** Local `uh_` tokens are retired, so a tool that still sends one gets a 401 that says what to change. Set its API key back to your own key and keep the base URL. To keep a daily limit from 1.0.3, send the header `x-usage-harbor-client` with the old client name.

</details>

## Optional: match your OpenAI bill

An OpenAI organization Admin key lets Usage Harbor read official usage and spend for the last seven UTC days, for the whole organization or one project. Enter it in **Sources and settings**, or set `OPENAI_ADMIN_KEY` before starting the app. It is saved in `secrets.json` in the app data folder, readable only by your user account on macOS and Linux, and sent only to `api.openai.com`.

## Command line

The CLI reads the numbers the desktop app has already collected. It runs from a source checkout and needs Node 22.13 or later in the 22.x series, or Node 23.4 or later.

```sh
node cli/usage-harbor.cjs daily
```

| Command | What it does |
| --- | --- |
| `daily`, `monthly`, `session` | Token and cost totals |
| `limits` | The latest plan limit readings |
| `digest --week` | Saves last week's digest as Markdown in the current folder, or as HTML with `--html` |
| `serve` | Shows usage on a server, [described below](#view-usage-on-a-server) |
| `mcp` | Runs the [local MCP server](#local-mcp-server) |

Reports, limits and digests take `--server <label>` for one server from **Sources and settings**, or `--server local` for this computer. Reports and limits also take `--json`, `--since YYYY-MM-DD`, `--until YYYY-MM-DD` and `--tool <id>`. Set `USAGE_HARBOR_DATA` to read another data folder.

<details>
<summary><b>How reports show missing counts and prices</b></summary>
<br>

- An unknown cost is null in JSON and blank in tables. `unpriced` counts those calls and `partial` marks a total that leaves them out.
- Token counts are known subtotals. `missingInput`, `missingCached` and `missingOutput` say how many records lack a count. Monthly reports carry the input and output ones. No marker means none are missing.
- `cacheWrite`, `cacheWrite1h` and `reasoning` are parts of the input and output, not extra tokens. A missing part does not mean zero.
- A report stops with an error if token sums pass the safe integer range or a cost total is not finite.
- With `--server`, a report says how many calls it left out because their label is no longer in settings. In JSON it returns an object with `rows` and `excluded`. For a named server, `limits` reads the Codex limits saved from its logs.
- The CLI and Monday digests never overwrite a file. To save a CLI digest elsewhere, run it from that folder with the absolute path to `cli/usage-harbor.cjs`. **Save a digest every Monday** in **Sources and settings** saves one to a folder you choose. With servers set up, **By server** splits its totals.

</details>

### View usage on a server

Run this on the server, with the same Node versions as above:

```sh
cd ~
git clone --branch v2.5.0 --single-branch https://github.com/Arittra-Bag/UsageHarbor.git
cd UsageHarbor
node cli/usage-harbor.cjs serve
```

On your laptop, run `ssh -L 8765:127.0.0.1:8765 <host>`, keep it open, and open the full token link the server printed. The page shows limits, today and this month from the server's own logs, read again every 10 minutes.

<details>
<summary><b>Options, and keeping it running</b></summary>
<br>

`--every 30s`, `--every 10m` or `--every 1h` changes the wait. `--port` changes the port. Use the same port on both ends of `ssh -L`. The numbers are kept in a `Usage Harbor Server` folder next to the desktop data folder, or in the folder set in `USAGE_HARBOR_DATA`. Ctrl+C finishes any import in progress and stops.

`--lan` serves on the first private IPv4 address instead of through the tunnel. Anyone on that subnet with the link can see the page over unencrypted HTTP.

To keep it running in tmux, use `tmux new -s usage-harbor`, start the command, and press Ctrl+B then D. `tmux attach -t usage-harbor` shows the link again.

On a systemd host, save this as `~/.config/systemd/user/usage-harbor.service`, with the path to your own Node:

```ini
[Unit]
Description=Usage Harbor server view

[Service]
ExecStart=/usr/bin/node %h/UsageHarbor/cli/usage-harbor.cjs serve
Restart=on-failure

[Install]
WantedBy=default.target
```

Stop the first `serve` with Ctrl+C. Run `systemctl --user daemon-reload`, then `systemctl --user enable --now usage-harbor.service`. Read the token link with `journalctl --user -u usage-harbor.service -n 20` and keep it private. To keep it running after logout, use `loginctl enable-linger "$USER"` if your host allows it.

</details>

### Local MCP server

Point a local MCP client at the CLI with its absolute path:

```json
{ "mcpServers": { "usage-harbor": { "command": "node", "args": ["/path/to/usage-harbor/cli/usage-harbor.cjs", "mcp"] } } }
```

Four read-only tools report limits, today's usage, a date range and model totals. Each takes an optional `server`. They leave out account labels and private identifiers, and group models outside the price list under one anonymous name with the number of rows it covers.

## Editor add-ons

A VS Code status bar item and a GNOME Shell indicator show your limits through the CLI. They are not published yet, so you install them from a source checkout. Start the desktop app once first, so there is something to read.

Install Node.js with npm and clone this repository. From its root, run `npm pack ./packaging/npm`. It prints the name of a `.tgz` file. Install that with `npm install --global ./<filename>`, then check it with `usage-harbor limits --json`. The CLI requires Node 22.13 or later in the 22.x series, or Node 23.4 or later.

<details>
<summary><b>VS Code</b></summary>
<br>

1. Copy `extensions/vscode` into the VS Code extensions folder as `usage-harbor.usage-harbor-status-0.0.1`. The folder is `~/.vscode/extensions` on macOS and Linux, and `%USERPROFILE%\.vscode\extensions` on Windows.
2. Restart VS Code. If the status bar says the CLI is unavailable, select it and set the absolute CLI path in Usage Harbor settings. On Windows, use the CLI's `.cmd` or `.exe` path.

</details>

<details>
<summary><b>GNOME Shell 45 through 49</b></summary>
<br>

1. Copy `extensions/gnome` to `~/.local/share/gnome-shell/extensions/usage-harbor@local`.
2. Run `glib-compile-schemas ~/.local/share/gnome-shell/extensions/usage-harbor@local/schemas` and enable Usage Harbor in the GNOME Extensions app. Restart the shell session if it is not listed.
3. If the CLI is not found, set its absolute path in the extension preferences.

</details>

If the CLI is not found, `npm prefix -g` shows where it went: `bin/usage-harbor` under that folder on macOS and Linux, and `usage-harbor.cmd` on Windows. The graphical session must also be able to find Node on its PATH.

## Build and test

Development needs Node 22.18 or later in the 22.x series, or Node 24 or later. The installed app needs no Node.

```sh
npm ci
npm test
npm start
```

<details>
<summary><b>More commands and CI</b></summary>
<br>

`npm run prices` refreshes the bundled price list. `npm run package -- --publish never` builds an installer for your system. On a Mac, `node test/desktop-smoke.cjs <absolute path to a playwright module>` walks every view of the app window.

- **Code checks** runs lint, coverage and an audit.
- **Installer builds** runs on native runners for each platform and architecture.
- **Linux installs** installs the x64 Debian package on Ubuntu 24.04 and Debian 12 and opens the app.
- **Window checks** walks every view on Linux and Windows and keeps screenshots as run artifacts.
- **README charts** draws the charts under [In numbers](#in-numbers) every day.

The landing page is a static site. For Vercel, use the `site` directory as the project root with framework preset **Other**.

</details>

<details>
<summary><a name="release"></a><b>Release</b></summary>
<br>

1. In a pull request, bump `version` in `package.json` and `package-lock.json`, update the version in `site/index.html` and the `git clone` line above, and add `docs/releases/<version>.md`.
2. Merge it. Wait for the **Installer builds** push run on `main` to pass. It builds and smoke-tests all six installers, including upgrades from an earlier release.
3. Run **Publish release** from `main` with that run's id: `gh workflow run release.yml -f run_id=<id>`. It checks that the run is a passing push build of the exact `main` commit, renames the installers, writes `SHA256SUMS.txt` and creates a draft release. Only the repository owner can run it, and the Windows Store package job must have passed too.
4. Check the draft and publish it. The site links to `releases/latest/download`, so its download buttons serve the new version on their own.

</details>

## Contributing

Bug reports and ideas are welcome in [GitHub Issues](https://github.com/Arittra-Bag/UsageHarbor/issues). If a tool you use is missing, an issue that says where it keeps its logs is a good place to start. For code changes, see [CONTRIBUTING.md](CONTRIBUTING.md). [SECURITY.md](SECURITY.md) covers security problems and [ACCESSIBILITY.md](ACCESSIBILITY.md) covers keyboard, screen reader and reduced motion support. By taking part, you agree to follow the [code of conduct](CODE_OF_CONDUCT.md).

## How it compares

If you use one account, your tool's own `/usage` or `/status` may be all you need. Other apps overlap with Usage Harbor too. This comes from their own docs and repos as of 22 December 2026. We have not run the other apps, so read "not found" as not found in their docs, not as proven missing.

<details>
<summary><b>Claude Code's /usage and Codex's /status</b></summary>
<br>

Both need no install and normally give a fresh reading of the plan limits of the account you are signed in to, inside a running session. Usage Harbor's no-setup Claude reading can be minutes to hours old.

Usage Harbor adds several accounts side by side, Claude Code and Codex in one window, notifications with no terminal open, the time each window would reach 100% at your pace, and a split of the current window by session, project and model.

</details>

<details>
<summary><b>CodeBurn</b></summary>
<br>

**[CodeBurn](https://github.com/getagentseal/codeburn)** is a free MIT app that reads local logs from 42 tools and shows today's spend in the menu bar or tray.

It is ahead in these ways: signed and notarized macOS builds and a Microsoft Store app, live Claude and Codex limits with no setup, support for Cursor, and a much larger community. Like Usage Harbor, it shows limits per account and forecasts when a window runs out.

Usage Harbor differs in these ways: it never reads a login, while CodeBurn reads live limits with each tool's stored login. It has no telemetry, while CodeBurn's is on by default and can be turned off. A split of the current window by session and project, and a ready command to continue on another account, were not found in CodeBurn's docs.

</details>

<details>
<summary><b>T3 Code</b></summary>
<br>

**[T3 Code](https://github.com/pingdotgg/t3code)** is a free MIT app that runs your coding agents for you. Its Usage page reads local history for Codex, Claude Code, Grok Build, OpenCode, Antigravity, Pi and Muse Code.

It is ahead in these ways: live limits with no extra setup, limits pooled across your machines, and a full agent app with a large community.

Usage Harbor differs in these ways: it runs no agents and only reads logs, so it works whichever app or terminal started the session. It reads tools that page does not list, such as Gemini CLI, Copilot CLI, Cline and Qwen Code. It sends no usage events, while T3 Code sends them by default. A run-out time, limit alerts, a tray item and a split of the current window were not found in T3 Code's docs.

</details>

Others: [ccusage](https://github.com/ccusage/ccusage) reports usage from the same logs in the terminal. [CodexBar](https://github.com/steipete/CodexBar) shows plan limits in the macOS menu bar and a Linux desktop app. [LiteLLM](https://github.com/BerriAI/litellm) and [Helicone](https://github.com/Helicone/helicone) are gateways that can limit spend and run as a server or in the cloud.

## In numbers

A GitHub Action redraws these charts every day from GitHub's own figures. Visitors come from the repository's traffic page, which keeps only 14 days, so the job keeps each day and the chart shows the last 30. Downloads count the .dmg, .exe and .deb installers of each release, with and without the version in the name.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Arittra-Bag/UsageHarbor/readme-charts/traffic-dark.svg">
    <img src="https://raw.githubusercontent.com/Arittra-Bag/UsageHarbor/readme-charts/traffic-light.svg" width="100%" alt="Hand-drawn bar chart of repository visitors per day over the last 30 days, updated daily">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Arittra-Bag/UsageHarbor/readme-charts/downloads-dark.svg">
    <img src="https://raw.githubusercontent.com/Arittra-Bag/UsageHarbor/readme-charts/downloads-light.svg" width="100%" alt="Hand-drawn bar chart of installer downloads per release, updated daily">
  </picture>
</p>

## License

[MIT](LICENSE)

Tool names and logos belong to their owners. The app shows them only to name each tool, and Usage Harbor is not affiliated with or endorsed by any of them. The MIT license covers this project's code, not those marks. [desktop/icons/NOTICE.md](desktop/icons/NOTICE.md) lists every logo file and its source, and an owner who wants its logo removed can [open an issue](https://github.com/Arittra-Bag/UsageHarbor/issues).
