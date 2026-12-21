<p align="center">
  <img src="docs/assets/hero.jpg" width="100%" alt="Usage Harbor. See which account has room left.">
</p>

<h1 align="center">Usage Harbor</h1>

<p align="center">
  <b>One lightweight local cockpit for 45 AI coding tools: plan limits per account, Pareto cost drivers, session drill-downs, and calm next-session advice without reading your logins.</b><br>
  A free, open source desktop app that shows each account's plan limits side by side and what your AI coding tools cost.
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
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/limits-dark.png">
    <img src="docs/images/limits-light.png" width="100%" alt="Plan limits with made-up sample data: three Claude Code accounts labeled Live with source and age, Codex and Copilot CLI limits, and the Continue in another folder card below">
  </picture>
</p>
<p align="center"><sub>Each account's limits, running on made-up sample data. It follows your light or dark setting.</sub></p>

## Your first minute

Usage Harbor is a free desktop app for macOS, Windows and Linux. It reads the usage logs your AI coding tools already keep and shows how much of each account's plan limits is left, which models and repos drive spend, and what to use next. There is no account, no key to paste and no telemetry. It never opens a login file.

1. **It finds your tools and accounts.** The first screen lists the tools it found on this computer. It offers the other Claude Code, Codex and Gemini CLI folders it finds, like `~/.claude-work`.
2. **It shows your plan limits, one row per account.** Claude Code, Codex and Copilot limits appear tagged **Live**, **Snapshot** or **Estimated**, with when each window resets and when you would reach 100% at your current pace.
3. **It warns you before the wall.** A notification comes when a limit passes 80% and again at 95%. You can pick other marks.
4. **It analyzes cost locally.** As it reads, Overview shows active sessions (**Active now**), Pareto 80/20 + Gini concentration across models and worktree-rolled-up projects, and spend across 45 AI coding tools at public API prices.
5. **It stays out of the way.** On macOS and Windows, closing the window keeps it running in the menu bar or tray, displaying today's spend, binding limit %, or both. On Linux, closing the window quits the app.

Usage stays on your computer unless you turn on phone view or local folder sync. Phone view shares limits and daily and monthly tool totals on a private network you select. Local folder sync writes aggregate summaries to a folder you choose. The usage ledger stores token counts and never stores prompts or answers. [docs/privacy.md](docs/privacy.md) lists every file it reads and every request it can make.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.png">
    <img src="docs/images/overview-light.png" width="100%" alt="The Usage Harbor overview with made-up sample data: 30-day API price cost, Plan value, Active now sessions, Live Claude Code, Codex and Copilot CLI limits, Continue in another folder card, and all-tools window breakdown">
  </picture>
</p>
<p align="center"><sub>The overview, running on made-up sample data. It follows your light or dark setting.</sub></p>

## Command line

With Node 22.13 or later in the 22.x series, or Node 23.4 or later, run `node cli/usage-harbor.cjs daily` from the source checkout (or `--help` for usage). The commands are `daily`, `monthly`, `session`, `limits`, `digest` and `mcp`, which runs the [local MCP server](#local-mcp-server). The release checkout also supports [`serve`](#view-usage-on-a-server). `daily`, `monthly`, `session` and `limits` take `--json` for JSON, `--since YYYY-MM-DD` and `--until YYYY-MM-DD` for inclusive local dates, and `--tool <id>` to select a source. Token counts are known subtotals. Daily reports add `missingInput`, `missingCached` or `missingOutput` when records lack those counts. Monthly reports carry `missingInput` and `missingOutput` for the token total. Each marker counts affected records, and an absent marker means none are missing. Daily and monthly rows may also show positive known subtotals for `cacheWrite`, `cacheWrite1h` and `reasoning`. These components can be incomplete and are not extra tokens to add to input or output. An absent component does not establish zero, and partial one-hour and total cache-write subtotals can differ. Reports stop with an error if token sums exceed the safe integer range or cost totals are not finite. An unknown cost is null in JSON and blank in tables. The `unpriced` count and `partial` flag identify totals that omit unpriced calls. Reports read an existing ledger and use the desktop data folder by default. Set `USAGE_HARBOR_DATA` to point to another ledger folder, such as the one created by `serve`.

Add `--server <label>` to filter a report to the exact server label in Settings. Use `--server local` for this computer, including folders currently added here. Filtered reports show how many calls they excluded because their label is missing from Settings. Filtered JSON returns an object with `rows` and `excluded` fields. The `excluded` field contains the call count and reason, even when the count is zero. Skipped session summaries are counted separately when present. For a named server, `limits --server <label>` reads saved Codex quota windows from its mirrored logs.

Run `node cli/usage-harbor.cjs digest --week` to save a Markdown digest in the current folder. Add `--html` for HTML. To save in another folder, run the command there using the absolute path to `cli/usage-harbor.cjs`. The CLI refuses to overwrite an existing digest file. The Settings action uses the native save dialog. **Save a digest every Monday** in Settings saves the last completed week to a folder you choose. Token counts are known subtotals and may omit unreported counts. When servers are configured, **By server** breaks down the totals into local usage, configured servers, and **Removed or unknown** usage. Add `--server <label>` or `--server local` to `digest --week` to save a filtered digest.

### View usage on a server

On the server, use Node 22.13 or later in the 22.x series, or Node 23.4 or later. Run from a checkout of the release tag.

```sh
cd ~
git clone --branch v2.5.0 --single-branch https://github.com/Arittra-Bag/UsageHarbor.git
cd UsageHarbor
node cli/usage-harbor.cjs serve
```

On your laptop, run `ssh -L 8765:127.0.0.1:8765 <host>`, replacing `<host>` with the SSH destination you normally use. Keep that session open, then open the full token link printed on the server. Use `--port` to change the port and follow the printed SSH command. Use the same port on both ends of `ssh -L` and open the printed `127.0.0.1` link as is. The server reads its local logs right away and waits 10 minutes between passes. Use `--every 30s`, `--every 10m` or `--every 1h` to change the wait.

The page shows limits found in the logs, today's totals and this month's totals. Usage Harbor keeps the ledger in a separate `Usage Harbor Server` folder next to the desktop data folder. Set `USAGE_HARBOR_DATA` to use a dedicated folder of your choice. Press Ctrl+C to close the listener and finish any import in progress.

To keep it running in tmux, start a session with `tmux new -s usage-harbor`, run the command from the checkout, and press Ctrl+B then D to detach. Use `tmux attach -t usage-harbor` to see the link again.

On a systemd host, save this unit as `~/.config/systemd/user/usage-harbor.service`. Use the absolute path to your Node executable in `ExecStart` if it differs from `/usr/bin/node`.

```ini
[Unit]
Description=Usage Harbor server view

[Service]
ExecStart=/usr/bin/node %h/UsageHarbor/cli/usage-harbor.cjs serve
Restart=on-failure

[Install]
WantedBy=default.target
```

Run `systemctl --user daemon-reload` and `systemctl --user enable --now usage-harbor.service`. Read the token link with `journalctl --user -u usage-harbor.service -n 20`. Keep the link private. To keep the service running after logout, use `loginctl enable-linger "$USER"` if your host allows it.

Use `--lan` to serve on the first available private IPv4 address instead of using the SSH tunnel. Anyone on that subnet with the link can see the page over unencrypted HTTP.

## What you get

| Feature | What it does |
| --- | --- |
| **Plan limits per account** | Claude Code, Codex and Copilot limits tagged **Live**, **Snapshot** (with calls logged since), or **Estimated**. Every reading shows its source and age, and stale readings are marked cleanly. Multiple accounts each get their own row plus 14-day daily peaks. |
| **More than one account** | Usage Harbor offers the other Claude Code, Codex and Gemini CLI folders it finds, like `~/.claude-work`. **Add folder** follows any other folder. |
| **Accounts & plan value** | **Sources and settings** lists each folder's organization, seat tier and role (with emails shown only there). Set provider or per-account monthly plan pricing in **Budgets** to drive Overview's **Plan value** ratio. |
| **Active now & session drill-down** | Live pills on Overview highlight sessions active in the last 15 minutes. Click any session in Overview or Activity for a slide-over showing main-agent vs subagent spend, model mix and recent calls. |
| **Alerts before the wall** | Notifications at the levels you pick, 80% and 95% by default, once per window and level. A **Run-out warning**, on by default, warns once when your pace would use up a limit before it resets. Choose Off, Auto (10% of the window) or Early (5% of the window). |
| **Continue in another folder** | When you have two or more folders for Claude Code, Codex or Gemini CLI, Overview offers **Copy to &lt;target&gt;** and a ready resume command for macOS/Linux or Windows. It stays collapsed until opened or until an account passes your first alert mark. |
| **What used this window** | Splits the current 5-hour window across Claude Code, Codex, Copilot CLI and other active tools by session, project, model and costly cache misses. |
| **Pareto 80/20 & worktree rollup** | Marks the top models and projects driving 80% of spend alongside the Gini concentration score, and automatically rolls git worktrees (Claude Code, Codex, T3 Code, Cursor, Conductor) up into their parent repository. |
| **Menu bar and tray modes** | Choose **Cost**, **Limit %**, **Both** or **Off** for the menu bar/tray title alongside quick limit status and relay control. Keeps running when closed on macOS and Windows. |
| **About 45 tools** | 35 sources, from Claude Code, Codex and Gemini CLI to Cline, Roo Code, Kilo Code, Zed, Antigravity, Amp, Goose and Kimi. The full list is under [What it reads](#what-it-reads). |
| **Every call priced** | The bundled LiteLLM price list covers 1,650 models from 14 providers, including cache reads, 5-minute and 1-hour cache writes, long-prompt tiers and fast mode. Your custom overrides win. |
| **Cost by tool, model, project and session** | In Activity, tool, app and search filters apply to **Sessions**. The calendar and weekday-by-hour rhythm show overall activity. **Context used** estimates the latest main-agent call as a share of the documented context window for supported Claude Code and Codex models. It shows `unknown` when a reliable estimate is unavailable. |
| **Project plans** | Click a project for six local cards: plan headroom, runway, model mix (with observed 30-day fallback), subagent handoff, cache waste and branch costs for the last 30 days. |
| **Suggestions** | Plans your next Claude Code, Codex or Copilot CLI session (accounts, main model, subagent value, role table with doc links and copyable prompts), plus observed model breakdowns across active non-metered tools like Antigravity, Gemini CLI and OpenCode. |
| **Price comparison** | Its own page below Suggestions. Use **Search the catalog** to filter by model or provider, choose a model and click **Add**. **Compare prices** shows what your past calls would cost on the models you used in that range and any models you added. |
| **Resource Planner** | Its own page below Price comparison. **Cost estimate** opens filled in from your usual session and shows a low, middle and high cost for a run before you start it, at API prices. **Check before a run** compares the high cost, or what your usual session really cost if that is more, with what is left of an app's daily limit, or shows a plan's limit reading, and answers fits, may not fit or unknown. **Workload forecast** estimates a run of several stages, with subagents and retries. **What if** shows what your past calls would have cost with a different share of input read from the cache, or with less input per call. |
| **Export summary & local folder sync** | Copy or save an anonymized **Markdown or JSON summary** (no file paths, session IDs or emails) or full **Export CSV**. Optionally sync aggregate device summaries through a synced folder you pick (iCloud Drive, Syncthing, Dropbox). |
| **Optional daily caps** | A local HTTP relay (`127.0.0.1:8766`) that forwards each tool's own API key and enforces hard daily spend caps per app. |
| **Update notice & on-demand check** | Automatic startup/hourly release check, with a **Check for updates** switch and a **Check for updates now** button in **Sources and settings**, with checksum-verified in-app updates on writable macOS installs and Windows outside Scoop and the Microsoft Store. Scoop uses `scoop update usage-harbor`. |
| **Looks at home** | System, Light and Dark appearance, native window chrome, accessible switches and radio groups, subtle ambient motion (off under Reduced Motion), and 24×24 crisp tool/maker icons. |

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/suggestions-dark.png">
    <img src="docs/images/suggestions-light.png" width="100%" alt="Suggestions with made-up sample data: a work account's 5 hour limit is 96% used, so the Claude Code card points to the side folder with the most room, shows room left per account, and lists role-matched models with prices and source links">
  </picture>
</p>
<p align="center"><sub>Suggestions, running on made-up sample data. It follows your light or dark setting.</sub></p>

## Editor add-ons

The add-ons run the Usage Harbor CLI locally. Start the desktop app once so it creates its ledger. Use a source checkout containing `cli`, `packaging/npm` and the `extensions` directories. The CLI package and add-ons are not published yet.

Install Node.js with npm. The CLI requires Node 22.13 or later in the 22.x series, or Node 23.4 or later. From the root of the source checkout, run:

```sh
npm pack ./packaging/npm
```

This prepares the local CLI package and prints the generated `.tgz` filename. Install that file with `npm install --global ./<filename>`, replacing `<filename>` with the printed name. This writes to your npm global prefix. Run `usage-harbor limits --json` to check it. If the command is not found, run `npm prefix -g` to find the prefix. The executable is `bin/usage-harbor` under that prefix on macOS and Linux, and `usage-harbor.cmd` under it on Windows. Use that absolute path in the add-on settings if discovery fails. The graphical session must also be able to find Node on its PATH.

### VS Code

1. Copy `extensions/vscode` from the source checkout into the VS Code extensions folder as `usage-harbor.usage-harbor-status-0.0.1`. The folder is `~/.vscode/extensions` on macOS and Linux, and `%USERPROFILE%\.vscode\extensions` on Windows.
2. Restart VS Code. If the status bar says the CLI is unavailable, select it and set the absolute CLI path in Usage Harbor settings. On Windows, use the CLI's `.cmd` or `.exe` path.

### GNOME

The indicator supports GNOME Shell 45 through 49.

1. Copy `extensions/gnome` from the source checkout to `~/.local/share/gnome-shell/extensions/usage-harbor@local`.
2. Run `glib-compile-schemas ~/.local/share/gnome-shell/extensions/usage-harbor@local/schemas` and enable Usage Harbor in the GNOME Extensions app. Restart the shell session if it is not listed.
3. If the CLI is not found, set its absolute path in the extension preferences.

## Install

The repository includes prepared npm, Scoop, winget and Homebrew manifests under `packaging/`. They are not published channels yet. The npm package provides the CLI and needs Node 22.13 or later in the 22.x series, or Node 23.4 or later. Before submitting the platform manifests, run `node scripts/fill-manifests.cjs <version> <path-to-SHA256SUMS.txt>` using the matching release checksums. The Homebrew cask installs the desktop app, not the CLI. The desktop and CLI packages include [third-party notices](THIRD_PARTY_NOTICES.md), including the LiteLLM price list license. The Scoop manifest extracts the Windows app without running its installer. Its Windows lifecycle has not been verified.

macOS may warn that the app is not notarized. Follow the **First launch** instructions below to open it.

<a name="upgrading-from-220"></a>**Upgrading from 2.2.0.** Your history, prices, caps, folders and settings carry over. On the first start, Usage Harbor re-reads affected local logs to repair worktree project names, so keep the original logs in place until then.

### One line, no prompt

Paste one line into a terminal. It downloads the latest release from GitHub, checks it against the release's `SHA256SUMS.txt`, installs it, and on macOS and Windows opens it. A file fetched this way is not marked as a browser download, so macOS and Windows do not show the first launch prompt. Run the same line again to update the app. Your settings and history are kept.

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

Pick an installer on the [download page](https://usage-harbor.vercel.app/#install) or from [GitHub Releases](https://github.com/Arittra-Bag/UsageHarbor/releases), where availability and checksums are listed. You do not need Homebrew, Node.js or Python.

| Platform | Installer | Architecture |
| --- | --- | --- |
| macOS | Disk image (.dmg) | Apple Silicon and Intel |
| Windows | NSIS setup (.exe) | Arm64 and x64 |
| Ubuntu 22.04 or later, Debian 12 | Debian package (.deb) | Arm64 and amd64 |

CI artifacts are for testing.

### First launch

This applies to an installer you downloaded in a browser. The one line install above skips it.

The installers are not yet signed by Apple or Microsoft, so each system asks once. Check the file against `SHA256SUMS.txt` from the release first.

- **macOS**: drag Usage Harbor to Applications and open it. macOS blocks it once. Open **System Settings → Privacy & Security**, click **Open Anyway**, and confirm with your password. On macOS 15 and later, right-click → Open no longer skips this step. The disk image window shows the same three steps, and on a Mac the download page has an **Open Privacy & Security** button that jumps straight to the right settings page. [Apple guide](https://support.apple.com/en-us/102445)
- **Windows**: if SmartScreen shows "Windows protected your PC", click **More info**, then **Run anyway**.
- **Ubuntu and Debian**: no extra step.

Then the first screen lists the tools it found, and the overview fills in while it reads.

<details>
<summary><a name="microsoft-store-package"></a><b>Microsoft Store package</b></summary>

CI also builds Store packages (`UsageHarbor-<version>-Windows-Store-<arch>.appx`, x64 and Arm64). The Store re-signs packages it accepts, so Store installs show no SmartScreen warning and need no certificate. To submit:

1. Create a free individual account at [storedeveloper.microsoft.com](https://storedeveloper.microsoft.com) and reserve the app name in Partner Center.
2. Copy **Package/Identity/Name**, **Package/Identity/Publisher** and **Package/Properties/PublisherDisplayName** from the app's **Product identity** page.
3. Save them as repository variables `MSIX_IDENTITY_NAME`, `MSIX_PUBLISHER` and `MSIX_PUBLISHER_DISPLAY_NAME`.
4. Run the **Installer builds** workflow, download the `usage-harbor-windows-store` artifact and upload both packages in a Partner Center submission.

Without those variables the packages use a placeholder identity. They prove the build works but the Store rejects them.

</details>

## What it reads

35 sources cover 45 tools. Each source reads model and token counts, and the folder, branch and session where the tool records them. [docs/privacy.md](docs/privacy.md) lists every path on every system.

<details>
<summary><b>Every source, where it reads and how often</b></summary>

The count comes from the display names in `desktop/sources.cjs`. 32 sources name one tool each. The Cline source names five (Cline, Cline CLI, Roo Code, Kilo Code and Zoo Code). The Kimi source names two (Kimi Code and Kimi CLI). The Pi source names Pi and OMP, and it also reads four forks it does not name (Prime Agent, Senpi, Kimchi and gajae-code). That makes 32 + 5 + 2 + 6 = 45. Antigravity's IDE and CLI are counted with Antigravity.

The table shows the main folder on macOS and Linux.

| Source | Tools | Where it reads |
| --- | --- | --- |
| Claude Code | Claude Code | `~/.claude/projects`, or each folder in `CLAUDE_CONFIG_DIR` |
| Codex | Codex | `sessions` and `archived_sessions` in `~/.codex` or `CODEX_HOME`, plain or `.zst` |
| OpenCode | OpenCode | `opencode.db` in `~/.local/share/opencode` |
| Gemini CLI | Gemini CLI | `~/.gemini/tmp` |
| Copilot CLI | Copilot CLI | `~/.copilot/session-state` and `session-store.db` |
| Copilot Chat | Copilot Chat in VS Code | `chatSessions` in VS Code's `workspaceStorage` |
| Cline | Cline, Cline CLI, Roo Code, Kilo Code, Zoo Code | Task logs in the `globalStorage` of VS Code, VS Code Insiders, VSCodium, Cursor and Windsurf, and `~/.cline/data/sessions` |
| Qwen Code | Qwen Code | `~/.qwen/projects` |
| Pi | Pi, OMP, Prime Agent, Senpi, Kimchi, gajae-code | `agent/sessions` in `~/.pi`, `~/.omp` and each fork's folder |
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

On macOS and Windows, Usage Harbor watches these folders and reads changed files within about 20 seconds, and everything again every 10 minutes, so an idle app reads almost nothing. On Linux it checks every file every 20 seconds instead. Only changed files are read, in a background thread. Logs that grow are read from where the last read stopped, and files that are rewritten or compressed are read again whole. The numbers stay in Usage Harbor's own database after Claude Code deletes its logs, which it does after 30 days by default. Each source can be turned off in **Sources and settings**.

A call seen twice, for example by the relay and in a Claude Code log, is counted once by its message or response id.

</details>

## Plan limits and accounts

Each limit says where its reading came from and how long ago it was taken:

- **Logs**: Codex writes its limits to its own session logs, so Codex limits need no setup.
- **Cached by Claude Code**: Claude Code keeps its last usage answer in its `.claude.json` file. Every 5 minutes Usage Harbor parses that file in memory and keeps only the usage answer.
- **Claude app**: the Claude desktop app keeps a short history of plan use. Usage Harbor reads the newest sample.
- **Statusline**: the opt-in statusline bridge below. It updates each time Claude Code redraws its statusline.
- **Codex check**: the opt-in Codex check below.

When several readings exist, the one the tool saw last wins. When there is none for Claude, Usage Harbor estimates the 5 hour window from your activity and marks it **Estimated**. An estimate has no percent, so it cannot set off an alert.

The Claude app saves a new reading only every few hours. When a reading is more than 15 minutes old and the tool has logged calls since, the limit is marked **Snapshot** with the time it was taken (such as "86% at 4:29 PM") and a muted bar, because more has been used since. Live readings carry the green **Live** badge.

<details>
<summary><a name="show-real-claude-limits-opt-in"></a><b>Show real Claude limits (opt-in)</b></summary>

Claude Code reports your real 5 hour and weekly limit use to its statusline command. **Show real Claude limits** in **Sources and settings** adds a small script to that statusline, with one click and your OK. Each Claude Code folder Usage Harbor reads has its own button, so every account can share fresh limits, and each button changes only that folder's `settings.json`. First launch offers it for the default folder, unticked until you choose.

The script saves the numbers for Usage Harbor and prints one line with today's spend and your limits. In a folder signed in to another account it prints that account's own limits. Your own statusline keeps running and prints first. Before the first change Usage Harbor backs up `settings.json` to `settings.json.usage-harbor-backup`, and **Undo** puts back the exact statusline you had. The script needs nothing installed, makes no network calls, and keeps working when the app is closed.

</details>

<details>
<summary><a name="codex-check-opt-in"></a><b>Codex check (opt-in)</b></summary>

**Codex check** in **Sources and settings** is off by default. When you turn it on, Usage Harbor starts your own `codex app-server` while the window is open, on the schedule set in **Check frequency**: Auto (5 to 60 minutes, faster near the limit), every 15 minutes or every hour. Each time it asks Codex for your plan limits, banked resets, account and workspace, and stops it. Codex uses its own login to answer. Usage Harbor never reads that login and never passes Codex the OpenAI Admin key. For another added Codex folder, use its **Check limits** button under **Accounts**. Each folder is off until you enable it, and **Stop checks** turns it off. Enabling a folder authorizes the account currently signed in there. If its login changes, stop checks and enable them again. Codex may use the new login before a changed account is detected. A folder log without an account ID stays marked as an unknown account and does not trigger account alerts.

</details>

<details>
<summary><a name="accounts-and-switching"></a><b>Accounts and switching</b></summary>

Usage Harbor looks in your home folder for other Claude Code, Codex and Gemini CLI folders, such as `~/.claude-work`, `~/.codex-personal` or `~/.gemini-work`, and offers each one. A Gemini CLI folder is the one you set `GEMINI_CLI_HOME` to, so `~/.gemini-work` holds its own `.gemini` folder. For each Claude Code folder it keeps the account fields from that folder's `.claude.json`: organization, seat tier, role and email. That file can also hold an API key, so it is parsed in memory and every other key is dropped. It never opens a login file. The email shows only in **Sources and settings**.

When you have two or more folders for Claude Code, Codex or Gemini CLI, the overview shows **Continue in another folder**. It names your busiest folder and stays collapsed until you open it. Once an account passes your first alert mark it opens by itself. Each folder in its picker shows how much of its limit is used, and the one with the most room comes first. It gives a ready command for macOS and Linux or for Windows that resumes the latest session of the folder you are leaving in the one you pick. When every other folder is past your first alert mark too, it says so. A Claude Code folder signed in to the same organization and email as the one you leave is not offered, because its limits are the same, and if every other folder is like that the card says so instead of offering a switch. It warns you when the move crosses from a work account to a personal one or between organizations. **Copy the session file first** copies that one session file into the other folder and never overwrites a file. When you come back to a folder that still has the copy from your last move, it adds only the turns made since. If both copies gained turns of their own, it copies nothing and says so. Usage Harbor runs nothing. You run the command yourself.

Gemini CLI has no limit reading in Usage Harbor, so its card starts from the default folder and does not open by itself. Run its command from the project's folder, as for Claude Code. Gemini CLI files a project's chats under a short name that each folder picks for itself, so the copy goes under the name the other folder already uses for that project, or under a new one with the `.project_root` file Gemini CLI looks for. If you set `GEMINI_FORCE_ENCRYPTED_FILE_STORAGE=true`, Gemini CLI keeps one login in the system keychain for every folder, so switching folders does not switch accounts. Copilot CLI is not offered: its source is not published, so it could not be checked that each `COPILOT_HOME` keeps its own login.

</details>

<details>
<summary><a name="remote-servers-over-ssh"></a><b>Remote servers over SSH</b></summary>

When you run your tools on a server, **Remote servers** in **Sources and settings** brings that usage into the app on this computer. Type the host the way you use it in a terminal, like `myserver` from `~/.ssh/config` or `user@host`, optionally choose the key file you pass with `ssh -i`, and click **Test connection**. The server is added only once the test works. If it fails, the app shows numbered steps for that failure. Use `name@host` if the server uses a different username from this computer. You can add several. Each row shows the last sync and its result, with **Sync now** and **Remove**.

It needs key based SSH that already works in a terminal, so `ssh myserver`, or `ssh -i <key file> myserver` with the key file you chose, must log in without asking for a password. A server on a port other than 22 needs a `Host` entry with `Port` in `~/.ssh/config`, and you type that entry's name. If your ssh agent is set only in your shell, add `IdentityAgent` for that host. Usage Harbor runs your own `ssh` in batch mode, so it never asks for a password, a passphrase or a host key. If the server is new to this computer, connect once in a terminal first. A key with a passphrase needs your ssh agent. The server needs `find` and `tar`, which Linux and macOS have. Nothing is installed or written on the server.

**Sync servers** defaults to **Auto**. Each server syncs again 5 minutes after copying files or 30 minutes after a quiet or failed sync. You can choose every 5 minutes, every 30 minutes, every hour or **Only when I click Sync now**. Adding a server starts its first sync at any pace.

**What is copied.** Usage Harbor copies supported usage logs and session databases, including OpenCode and Copilot CLI databases. The [file list and exclusions](docs/privacy.md#files-copied-from-servers) describe what it copies and leaves out. The app keeps whole copies in `remote/<host>` in its data folder, so they can hold the prompts and answers the tool saved. **Remove** deletes these copies.

**Named plan limits.** When mirrored Codex logs contain current quota readings, **Plan limits** shows them under the server's name.

</details>

## Understand the numbers

- **Cost** is what the tokens cost at public API prices. Prices come from the [LiteLLM price list](https://github.com/BerriAI/litellm) (MIT), bundled with the app and refreshed daily from GitHub. **Update daily** turns that download off. The math covers uncached input, cache reads, 5 minute and 1 hour cache writes, output including reasoning, long prompt tiers, fast mode and US-only inference. Your own prices in **Sources and settings** win over the list. Models without a price are listed there.
- On a **subscription**, cost is the value you got, not a bill. **Plan value** divides the last 30 days of Claude Code and Codex cost by what you pay per month, which you enter in **Budgets**.

<details>
<summary><b>Limits, forecasts, project plans and suggestions</b></summary>

- **Plan limits** show each window's percent used, its even pace, when it resets and, at the current pace, when it would reach 100%. The headline names the closest known limit, the earliest reliable projected run-out when it differs, and how many accounts have a current reading. Each provider row names its tightest known limit, logged tokens, cost and plan spend. Notifications come at the levels you pick, 80% and 95% by default, once per window and level. With **Check provider status** on, a banner shows when a provider you used this week reports an outage, and its row gets a **Service incident** chip.
- **What used this window** splits the current Claude or Codex window by session, project, model and subagent, and lists the costly cache misses, which resend the whole conversation at full input price. A Claude app reading has no reset time, so then the window is the 5 hour block estimated from your activity, and the card says so.
- **Next 7 days** estimates spend from the previous 56 full days. The range is a distribution-free bound (Cantelli's inequality), so actual spend can still fall outside it. When the range is too wide to help, the card says it is a rough guess instead.
- **By model and By project** mark the items that together make up 80% of cost and compute Gini concentration. Git worktree sessions roll up cleanly into their parent repository name. **Prompt cache** shows the share of input served from cache and what that saved.
- **Project plans** read the project's last 30 days of calls and limit readings. They are plain arithmetic on your own history and call no model.
- **Advice level** in **Sources and settings** (Off, Fewer, Balanced or More) sets how readily Suggestions flags tiny outputs from expensive models and low cache reuse in your logs.
- **Suggestions** read the last 30 days of calls and the limit readings of each account. When a tool has more than one account, the card plans for the one with the most room, and **Plan for** picks another. Once a limit reaches your first alert mark, the card leads with that limit and when it resets, then points to another folder with room, the cheapest model in the table or the reset. A usual session is the middle one by cost from the last 14 days, and its share of each limit comes from the pace you have shown. Model advice comes from a small table in `desktop/roles.cjs` that links each vendor page and the day it was checked. Model lines name a full model id, and a line for another folder starts the tool there with `CLAUDE_CONFIG_DIR` or `CODEX_HOME`. The Claude Code prompt names subagent models by alias, because its Agent tool takes only an alias, and the version pins beside it hold each alias on the version shown. Each row's price is that exact version's list price. Copilot CLI bills those same per-token prices in AI credits, which a test checks against GitHub's own table.

</details>

## Privacy and security

[docs/privacy.md](docs/privacy.md) lists every file Usage Harbor reads, everything it keeps and every request it can make.

- Logs and databases are opened read only. The usage ledger stores token counts, model, time, folder name, branch and session id. It never stores prompts, answers, tool output or keys. The organization or account id a call was billed to is kept only as a short hash. The relay keeps the last four characters of a key to tell keys apart.
- No account, no telemetry and no keychain prompts. Usage Harbor never uses the OS keychain and never opens a tool's `auth.json` or other login file. A key that sits inside `.claude.json` is dropped in memory and never stored or sent.
- The relay listens on 127.0.0.1 only, refuses other host names and any browser origin, and blocks OpenAI organization endpoints. Do not expose its port on a network or through a tunnel.
- Phone view is off by default. If you turn it on and select a private network, a session link lets devices on that subnet read limits and daily and monthly tool totals. The connection is unencrypted, and private networks can include VPNs or routed networks. Use it only on a network you trust.
- The window loads only local files under a strict content policy, with the spellchecker off so it never downloads dictionaries.
- By default, two requests go out on their own: the daily price list from GitHub, and a check of the latest release through the GitHub API when the app starts, every hour and when the computer wakes. The check only shows a notice. The new installer and its `SHA256SUMS.txt` are downloaded from the GitHub release only when you click **Update and restart**. **Update daily** and **Check for updates** turn the two checks off.
- **Remote servers** is off until you add a server. Then Usage Harbor runs your own `ssh` to that server only, copies its usage logs and supported session databases to this computer and sends your usage to no one. See [Remote servers over SSH](#remote-servers-over-ssh).
- App data lives in the operating system's app data folder. **Show folder** in **Sources and settings** opens it, and **Export CSV** saves every call.

## Optional: hard daily limits with the relay

Logs show spend after the fact. To stop an app that uses an API key, route it through the local relay. It forwards the app's own key to OpenAI or Anthropic, records the call, and answers 429 once the app's daily limit is spent.

<details>
<summary><b>Set up the relay</b></summary>

```sh
export OPENAI_BASE_URL=http://127.0.0.1:8766/v1
export ANTHROPIC_BASE_URL=http://127.0.0.1:8766/anthropic
```

Keep your API key where it is and set a limit per app in **Budgets**. Apps are named from their User-Agent, so Codex, Claude Code, OpenCode, the OpenAI and Anthropic SDKs and LiteLLM are recognized. Any other app can name itself with an `x-usage-harbor-client` header. Windows PowerShell uses `$env:OPENAI_BASE_URL` and `$env:ANTHROPIC_BASE_URL`.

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

Codex signed in with ChatGPT and Claude Code signed in with a Claude plan need no relay. Their usage is read from logs, and a plan has no per-token bill to cap. If you route them anyway, each call still counts once.

The relay meters Responses, Chat Completions, Embeddings and Anthropic Messages, streaming included. Other calls under `/v1` and `/anthropic/v1` pass through unmetered. Streaming Chat Completions needs `stream_options.include_usage` for token counts. A limit refuses calls with HTTP 429 in the provider's own error format and `x-should-retry: false`, so the SDKs do not retry. The relay switch in the menu bar stops all relay traffic at once. A call already running can finish past the limit, and only priced calls count toward it.

<a name="upgrading-from-103"></a>**Upgrading from 1.0.3.** Local `uh_` tokens are retired. The relay no longer stores an API key, so a tool that still sends a `uh_` token gets a 401 that says what to change: set its API key back to your own key and keep the base URL. Your history, prices and daily limits are kept. Daily limits set in 1.0.3 belong to the old token names. To keep one, send the header `x-usage-harbor-client` with the old client name.

</details>

## Optional: match your OpenAI bill

An optional OpenAI organization Admin key lets Usage Harbor read official usage and spend for the last seven UTC days, for the whole organization or one project. Enter it in **Sources and settings**, or set `OPENAI_ADMIN_KEY` before starting the app. The key is saved in `secrets.json` in the app data folder, readable only by your user account, and sent only to `api.openai.com`. Usage Harbor never uses the OS keychain, because unsigned updates made macOS ask for the login password again and again. Anthropic billing sync waits for Anthropic's new analytics API.

## FAQ

<details>
<summary><b>Is the cost a bill?</b></summary>
<br>
No. Cost is what the tokens would cost at public API prices. On a subscription, that is the value you got, not what you pay. To check real OpenAI spend, add an Admin key as described above.
</details>

<details>
<summary><b>What is the difference between Live, Snapshot and Estimated limits?</b></summary>
<br>
<b>Live</b> means the reading came straight from the tool or statusline bridge recently. <b>Snapshot</b> means a slightly older disk reading with new calls logged since. <b>Estimated</b> means no reading was found on disk, so Usage Harbor estimated the Claude 5 hour window from local activity. Turning on <b>Show real Claude limits</b> keeps readings Live each time Claude Code redraws its statusline.
</details>

<details>
<summary><b>Why does macOS or Windows warn me when I open it?</b></summary>
<br>
macOS builds are ad hoc signed without notarization, and direct Windows installers are unsigned, so each system asks once. On supported direct installs, <b>Update and restart</b> and the one-line installers update without asking again. Scoop copies use <code>scoop update usage-harbor</code>. The Store re-signs packages it accepts, and Store copies update through the Store. If macOS ever says Usage Harbor was prevented from modifying apps, allow it under <b>Privacy & Security → App Management</b>, or run the one-line installer. The steps are under <a href="#first-launch">First launch</a>. Check the file against <code>SHA256SUMS.txt</code> first.
</details>

<details>
<summary><b>Does it send my data anywhere?</b></summary>
<br>
Your usage stays on your computer unless you turn on phone view or local folder sync. Local folder sync writes aggregate device summaries to a folder you choose. Phone view needs a private network you select. Then devices on that subnet with the session link can read limits and daily and monthly tool totals. Phone view is off by default and its connection is unencrypted. The usage ledger never stores prompts or answers. By default, it requests a daily price list from GitHub and checks for releases hourly. You can turn both off. The relay, the OpenAI Admin key and the Codex check only talk to the providers you already use, and only when you set them up. A server you add under Remote servers is reached with your own ssh, and only to copy its usage logs and supported session databases to this computer. Those whole-file copies can hold the prompts and answers saved by the tool. **Remove** deletes the copies. <a href="docs/privacy.md">docs/privacy.md</a> has the full list.
</details>

<details>
<summary><b>Do I need the relay?</b></summary>
<br>
Only if you want a hard daily cap for an app that uses an API key. Everything else works from the logs your tools already keep.
</details>

<details>
<summary><b>Does Usage Harbor check provider status?</b></summary>
<br>
Only if you turn on <b>Check provider status</b>. It then requests public status from Claude and GitHub at most every 15 minutes per service until you turn it off. Those requests send nothing about your usage.
</details>

## Build and test

Development requires Node 22.13 or later in the 22.x series, or Node 23.4 or later. Users of packaged installers do not need a development runtime.

<details>
<summary><b>Commands and CI</b></summary>

```sh
npm ci
npm test
npm start
npm run prices
npm run package -- --publish never
```

The installer workflow runs on native runners for each platform and architecture. The **Linux installs** workflow installs the Debian package on Ubuntu 24.04 and Debian 12 and opens the installed app. The **Window checks** workflow walks every view of the app window on Linux and Windows and keeps screenshots of first launch and of each view at full and narrow width as run artifacts. On a Mac, run the same walk with `node test/desktop-smoke.cjs <absolute path to a playwright module>`. For the landing page, use the `site` directory as the Vercel project root with framework preset **Other**. The static site does not process credentials or metered requests.

</details>

<details>
<summary><a name="release"></a><b>Release</b></summary>

1. In a pull request, bump `version` in `package.json` and `package-lock.json` and add `docs/releases/<version>.md`.
2. Merge it. Wait for the **Installer builds** push run on `main` to pass. It builds and smoke-tests all six installers, including upgrades from an earlier release.
3. Run **Publish release** from `main` with that run's id: `gh workflow run release.yml -f run_id=<id>`. It checks that the run is a passing push build of the exact `main` commit, renames the installers, writes `SHA256SUMS.txt` and creates a draft release.
4. Check the draft and publish it. The site links to `releases/latest/download`, so its download buttons serve the new version on their own.

</details>

## Local MCP server

For a local MCP client, configure the stdio server with the absolute path to the CLI:

```json
{ "mcpServers": { "usage-harbor": { "command": "node", "args": ["/path/to/usage-harbor/cli/usage-harbor.cjs", "mcp"] } } }
```

The four read-only tools report limits, today's usage, a date range and model totals. They omit account labels and private identifiers. Each takes an optional `server` string matching a label in Settings or `local` for this computer and its currently added folders. The limits tool uses saved Codex quota windows for a named server. Filtered results include `excluded` with the count and reason. Usage reports name models in the bundled price catalog and combine other models into an anonymous bucket, with the number of affected rows.

## Contributing

Bug reports and ideas are welcome in [GitHub Issues](https://github.com/Arittra-Bag/UsageHarbor/issues). If a tool you use is missing from the list above, an issue with where it keeps its logs is a good place to start. For code changes, run `npm test` and the desktop walk from **Build and test** before you open a pull request. See [CONTRIBUTING.md](CONTRIBUTING.md) for the details and [SECURITY.md](SECURITY.md) to report a security problem. [ACCESSIBILITY.md](ACCESSIBILITY.md) covers keyboard, screen reader and reduced motion support. By taking part, you agree to follow the [code of conduct](CODE_OF_CONDUCT.md).

## Why not just /usage?

If you use one account, the tools' own commands may be all you need.

<details>
<summary><b>What /usage and /status show, and what Usage Harbor adds</b></summary>

This is what their docs and community posts said on 2 December 2026.

- Claude Code's `/usage` shows plan usage bars for the signed-in account and what counts against its limits. Its statusline input carries the 5 hour and weekly percent and reset time.
- Codex's `/status` shows the 5 hour and weekly limits, and Codex warns in the terminal as a limit nears.
- Both need no install and give a fresh reading. Usage Harbor's no-setup Claude reading can be a few minutes old.

Each of them shows the account that is signed in, inside a running session. Usage Harbor adds the parts around that.

- Several accounts side by side, one row each, with Claude Code and Codex in one window.
- Notifications at the marks you pick, with no terminal session open.
- The time each window would reach 100% at your pace, and a line of daily peaks for the last 14 days.
- The current window split by session, project and model.

</details>

## How it compares

Usage Harbor is not the only app that does this. CodeBurn and T3 Code overlap with it a lot. What follows comes from their own repos and docs as of 2 December 2026. We have not run either app, so read "not found" as not found in their docs, not as proven missing.

<details>
<summary><b>CodeBurn</b></summary>

**[CodeBurn](https://github.com/getagentseal/codeburn)** is a free MIT app that reads local logs from 42 tools and shows today's spend in the menu bar or tray. It is ahead of Usage Harbor in four ways.

- Its macOS builds are signed and notarized, and it has a Microsoft Store app. Usage Harbor's installers are not signed yet, so macOS and Windows warn you once.
- It reads live Claude and Codex limits with no setup. Usage Harbor reads the last reading Claude Code saved, which can be a few minutes old, and needs the opt-in statusline bridge or Codex check for a reading taken right now.
- It reads Cursor, which Usage Harbor does not.
- It is much better known, with thousands of stars and a longer track record.

Usage Harbor is ahead in other places. CodeBurn reads live limits by signing requests with each tool's stored login. Usage Harbor never reads a login. CodeBurn's README says it does not predict when you run out. Usage Harbor shows when each window would reach 100% at your pace. CodeBurn's desktop app asks about telemetry on first launch, with the switch on by default outside Europe. Usage Harbor has no telemetry. A split of the current window by session and project, limits per account and a ready command to continue on another account were not found in its docs.

</details>

<details>
<summary><b>T3 Code</b></summary>

**[T3 Code](https://github.com/pingdotgg/t3code)** is a free MIT app that runs your coding agents for you. Its Usage page reads local history for Codex, Claude Code, Grok Build, OpenCode, Antigravity, Pi and Muse Code. It is ahead of Usage Harbor in three ways.

- It shows live limits with no extra setup, Claude included.
- It pools each account's limits across your machines.
- It is a full agent app with a large community and a fast release pace, not only a tracker.

Usage Harbor runs no agents. It only reads the logs your tools already write, so it works whichever app or terminal started the session, and it labels each session with that app. It also reads tools T3 Code's Usage page does not list, such as Gemini CLI, Copilot CLI, Cline, Roo Code, Kilo Code and Qwen Code. A run-out time, limit alerts, a tray item and a split of the current window were not found in T3 Code's docs. T3 Code sends usage events by default. Usage Harbor sends none.

</details>

Others: [ccusage](https://github.com/ccusage/ccusage) reports usage from the same logs in the terminal. [CodexBar](https://github.com/steipete/CodexBar) shows plan limits in the macOS menu bar. [LiteLLM](https://github.com/BerriAI/litellm) and [Helicone](https://github.com/Helicone/helicone) are gateways with budgets that run as a server or in the cloud.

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
