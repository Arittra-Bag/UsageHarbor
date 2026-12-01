<p align="center">
  <img src="docs/assets/hero.jpg" width="100%" alt="Usage Harbor. See what your AI tools cost, right on your computer.">
</p>

<p align="center">
  <b>Install it, open it, and your AI usage is already there.</b><br>
  A free, open source desktop app that shows what your AI coding tools cost and how much of your plan limits is left.
</p>

<p align="center">
  <a href="https://github.com/Arittra-Bag/UsageHarbor/releases/latest"><img src="https://img.shields.io/github/v/release/Arittra-Bag/UsageHarbor?label=release&color=F2541B" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Arittra-Bag/UsageHarbor?color=0E1726" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-3A4556" alt="macOS, Windows and Linux">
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
  <img src="docs/assets/product.jpg" width="100%" alt="The Usage Harbor overview in dark mode: cost for the last 30 days, plan value, and Claude Code and Codex plan limits marked Actual">
</p>
<p align="center"><sub>The overview, running on made-up sample data.</sub></p>

## Why it exists

AI coding tools are easy to start and hard to keep track of. The cost of each session is spread across logs you never open, and plan limits stay invisible until you hit a wall in the middle of your work. Usage Harbor reads the numbers your tools already write down and turns them into one calm view: what you spent, where it went, and how long you have before a limit runs out.

Everything stays on your computer. It reads token counts, never prompts or answers. There is no account and no telemetry.

## What you get

| Feature | What it does |
| --- | --- |
| **Nothing to set up** | It finds the logs your tools already keep. No keys to paste, no account. The first screen lists what it found. |
| **Every call priced** | Prices come from the open LiteLLM price list, with cache reads, 5 minute and 1 hour cache writes, long prompt tiers and fast mode. Your own prices win. |
| **Cost by tool, model, project and session** | See which folder, branch or session the money went to, plus a 6 month calendar and a weekday by hour rhythm. |
| **Plan limits you can trust** | Claude Code, Codex and Copilot limits, each marked **Actual** or **Estimate**, with when it resets and, at your pace, when it would run out. |
| **What used this window** | The current Claude or Codex window split by session, project, model and subagent, with the cache misses that cost the most. |
| **Alerts before the wall** | Notifications at the levels you pick, 80% and 95% by default, once per window and level. |
| **Plan value** | See what your Claude and ChatGPT plans delivered at API prices. |
| **Menu bar and tray** | Today's spend, plan limits, a relay switch and quick actions. It keeps running when you close the window on macOS and Windows. |
| **Show real Claude limits** | An opt-in statusline bridge, offered on first launch, that brings Claude Code's real 5 hour and weekly numbers in. One click to undo. |
| **More than one account** | **Add another folder** follows a second account, like a work Claude config folder or a second Codex home. |
| **Optional daily caps** | A local relay that forwards each tool's own key and stops an app at its daily limit. |
| **Update notice** | A daily check tells you when a newer release is out. It never downloads anything by itself. |

## How it works

1. **Your tools keep a log.** Claude Code, Codex and the others write a usage log on your computer as you work.
2. **Usage Harbor reads and prices it.** It opens those logs read only, picks up new calls within about 20 seconds, and prices each one from the LiteLLM list.
3. **You see the whole picture.** Cost, plan limits, alerts and a summary in the menu bar or tray. The numbers stay after Claude Code deletes its own logs.

## Supported tools

| Tool | Where it reads | What it reads |
| --- | --- | --- |
| Claude Code | `~/.claude/projects`, or each folder in `CLAUDE_CONFIG_DIR` | Each model call: model, tokens, 5 minute and 1 hour cache writes, folder, branch and session |
| Codex | `sessions` and `archived_sessions` in `~/.codex` or `CODEX_HOME`, plain or `.zst` | Each response: model, tokens, folder and session, plus the weekly plan limit |
| OpenCode | `opencode.db` in `~/.local/share/opencode` or `XDG_DATA_HOME`, read only | Each finished message: provider, model, tokens and OpenCode's own cost |
| Gemini CLI | `chats` folders under `~/.gemini/tmp`, or `GEMINI_CLI_HOME` | Each response: model and tokens, thoughts counted as output |
| Copilot CLI | `~/.copilot/session-state`, and `session-store.db` when present | Each call: model, tokens and its cost, plus the premium-request quota |
| Cline, Roo Code, Kilo Code | Task logs in the `globalStorage` of VS Code, VS Code Insiders, VSCodium, Cursor and Windsurf | Each request: tokens, cache reads and writes, and the extension's own cost |
| Qwen Code | `chats` folders under `~/.qwen/projects` | Each response: model and tokens |

On macOS and Windows, Usage Harbor watches these folders and reads changed files within about 20 seconds, and everything again every 10 minutes, so an idle app reads almost nothing. On Linux it checks every file every 20 seconds instead. Only changed files are read, in a background thread. Logs that grow are read from where the last read stopped, and files that are rewritten or compressed are read again whole. The numbers stay in Usage Harbor's own database after Claude Code deletes its logs, which it does after 30 days by default. Each source can be turned off in **Sources and settings**.

A call seen twice, for example by the relay and in a Claude Code log, is counted once by its message or response id.

## Understand the numbers

- **Cost** is what the tokens cost at public API prices. Prices come from the [LiteLLM price list](https://github.com/BerriAI/litellm) (MIT), bundled with the app and refreshed daily from GitHub. **Update daily** turns that download off. The math covers uncached input, cache reads, 5 minute and 1 hour cache writes, output including reasoning, long prompt tiers, fast mode and US-only inference. Your own prices in **Sources and settings** win over the list. Models without a price are listed there.
- On a **subscription**, cost is the value you got, not a bill. **Plan value** divides the last 30 days of Claude Code and Codex cost by what you pay per month, which you enter in **Budgets**.
- **Plan limits** show the Codex windows from Codex's own logs, the Copilot premium-request quota, and Claude Code's 5 hour and weekly limits. Each is marked **Actual** when it comes from the tool itself, or **Estimate** when the Claude numbers are guessed from activity because the statusline bridge is off. Each window shows when it resets and, at the current pace, when it would run out. Notifications come at the levels you pick, 80% and 95% by default, once per window and level.
- **What used this window** splits the current Claude or Codex window by session, project, model and subagent, and lists the costliest cache misses, which resend the whole conversation at full input price.
- **Next 7 days** estimates spend from the previous 56 full days. The range is a distribution-free bound (Cantelli's inequality), so actual spend can still fall outside it. When the range is too wide to help, the card says it is a rough guess instead.
- **By model** marks the fewest models that make up 80% of cost. **Prompt cache** shows the share of input served from cache and what that saved.

## Real Claude limits in your terminal

Claude Code reports your real 5 hour and weekly limit use to its statusline command. **Show real Claude limits** adds a small script to that statusline, with one click and your OK. First launch offers it, unticked until you choose, and you can turn it on later in **Sources and settings**.

The script saves the numbers for Usage Harbor and prints one line with today's spend and your limits. Your own statusline keeps running and prints first. Before the first change Usage Harbor backs up `settings.json` to `settings.json.usage-harbor-backup`, and **Undo** puts back the exact statusline you had. The script needs nothing installed, makes no network calls, and keeps working when the app is closed. Without it, Claude limits stay an estimate, because the only other source is an unofficial endpoint that needs your login token.

## Privacy and security

- Logs are opened read only. Only token counts, model, time, folder name, branch and session id are stored, never prompts, answers, tool output or keys. The relay keeps the last four characters of a key to tell keys apart.
- No account, no telemetry and no keychain prompts. Usage Harbor never uses the OS keychain and never asks for a login token.
- The relay listens on 127.0.0.1 only, refuses other host names and any browser origin, and blocks OpenAI organization endpoints. Do not expose its port on a network or through a tunnel.
- The window loads only local files under a strict content policy.
- Two requests go out on their own: the daily price list from GitHub, and a daily check of the latest release through the GitHub API, which only shows a notice and opens the release page when you click. **Update daily** and **Check for updates** turn them off.
- App data lives in the operating system's app data folder. **Show folder** in **Sources and settings** opens it, and **Export CSV** saves every call.

## Install

Pick an installer on the [download page](https://usage-harbor.vercel.app/#install) or from [GitHub Releases](https://github.com/Arittra-Bag/UsageHarbor/releases), where availability and checksums are listed. You do not need Homebrew, Node.js or Python.

| Platform | Installer | Architecture |
| --- | --- | --- |
| macOS | Disk image (.dmg) | Apple Silicon and Intel |
| Windows | NSIS setup (.exe) | Arm64 and x64 |
| Ubuntu 22.04 or later, Debian 12 | Debian package (.deb) | Arm64 and amd64 |

CI artifacts are for testing.

### First launch

The installers are not yet signed by Apple or Microsoft, so each system asks once. Check the file against `SHA256SUMS.txt` from the release first.

- **macOS**: drag Usage Harbor to Applications and open it. macOS blocks it once, and again after each update. Open **System Settings → Privacy & Security**, click **Open Anyway**, and confirm with your password. On macOS 15 and later, right-click → Open no longer skips this step. The disk image window shows the same three steps, and on a Mac the download page has an **Open Privacy & Security** button that jumps straight to the right settings page. [Apple guide](https://support.apple.com/en-us/102445)
- **Windows**: if SmartScreen shows "Windows protected your PC", click **More info**, then **Run anyway**.
- **Ubuntu and Debian**: no extra step.

Then the first screen lists the tools it found, and the overview fills in while it reads.

### Microsoft Store package

CI also builds Store packages (`UsageHarbor-<version>-Windows-Store-<arch>.appx`, x64 and Arm64). The Store re-signs packages it accepts, so Store installs show no SmartScreen warning and need no certificate. To submit:

1. Create a free individual account at [storedeveloper.microsoft.com](https://storedeveloper.microsoft.com) and reserve the app name in Partner Center.
2. Copy **Package/Identity/Name**, **Package/Identity/Publisher** and **Package/Properties/PublisherDisplayName** from the app's **Product identity** page.
3. Save them as repository variables `MSIX_IDENTITY_NAME`, `MSIX_PUBLISHER` and `MSIX_PUBLISHER_DISPLAY_NAME`.
4. Run the **Installer builds** workflow, download the `usage-harbor-windows-store` artifact and upload both packages in a Partner Center submission.

Without those variables the packages use a placeholder identity. They prove the build works but the Store rejects them.

## Optional: hard daily limits with the relay

Logs show spend after the fact. To stop an app that uses an API key, route it through the local relay. It forwards the app's own key to OpenAI or Anthropic, records the call, and answers 429 once the app's daily limit is spent.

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

### Upgrading from 1.0.3

Local `uh_` tokens are retired. The relay no longer stores an API key, so a tool that still sends a `uh_` token gets a 401 that says what to change: set its API key back to your own key and keep the base URL. Your history, prices and daily limits are kept. Daily limits set in 1.0.3 belong to the old token names. To keep one, send the header `x-usage-harbor-client` with the old client name.

## Optional: match your OpenAI bill

An optional OpenAI organization Admin key lets Usage Harbor read official usage and spend for the last seven UTC days, for the whole organization or one project. Enter it in **Sources and settings**, or set `OPENAI_ADMIN_KEY` before starting the app. The key is saved in `secrets.json` in the app data folder, readable only by your user account, and sent only to `api.openai.com`. Usage Harbor never uses the OS keychain, because unsigned updates made macOS ask for the login password again and again. Anthropic billing sync waits for Anthropic's new analytics API.

## FAQ

<details>
<summary><b>Is the cost a bill?</b></summary>
<br>
No. Cost is what the tokens would cost at public API prices. On a subscription, that is the value you got, not what you pay. To check real OpenAI spend, add an Admin key as described above.
</details>

<details>
<summary><b>What is the difference between Estimate and Actual limits?</b></summary>
<br>
<b>Actual</b> means the number comes from the tool itself, like Codex's own logs, the Copilot quota or Claude Code's statusline. <b>Estimate</b> means Usage Harbor guessed the Claude numbers from your activity because <b>Show real Claude limits</b> is off. Turn it on to make Claude limits Actual.
</details>

<details>
<summary><b>Why does macOS or Windows warn me when I open it?</b></summary>
<br>
macOS builds are ad hoc signed without notarization, and Windows builds are unsigned, so each system asks once. macOS asks again after each update. The steps are under <a href="#first-launch">First launch</a>. Check the file against <code>SHA256SUMS.txt</code> first.
</details>

<details>
<summary><b>Does it send my data anywhere?</b></summary>
<br>
No. Your usage stays on your computer, and prompts and answers are never stored. The only requests it makes on its own are the daily price list from GitHub and a daily release check, and you can turn both off. The relay and the OpenAI Admin key only talk to the providers you already use.
</details>

<details>
<summary><b>Do I need the relay?</b></summary>
<br>
Only if you want a hard daily cap for an app that uses an API key. Everything else works from the logs your tools already keep.
</details>

## Build and test

Development requires Node 22.12 or newer. Users of packaged installers do not need a development runtime.

```sh
npm ci
npm test
npm start
npm run prices
npm run package -- --publish never
```

The installer workflow runs on native runners for each platform and architecture. The **Linux installs** workflow installs the Debian package on Ubuntu 24.04 and Debian 12 and opens the installed app. The **Window checks** workflow walks every view of the app window on Linux and Windows and keeps screenshots of first launch and of each view at full and narrow width as run artifacts. On a Mac, run the same walk with `node test/desktop-smoke.cjs <absolute path to a playwright module>`. For the landing page, use the `site` directory as the Vercel project root with framework preset **Other**. The static site does not process credentials or metered requests.

### Release

1. In a pull request, bump `version` in `package.json` and `package-lock.json` and add `docs/releases/<version>.md`.
2. Merge it. Wait for the **Installer builds** push run on `main` to pass. It builds and smoke-tests all six installers, including upgrades from an earlier release.
3. Run **Publish release** from `main` with that run's id: `gh workflow run release.yml -f run_id=<id>`. It checks that the run is a passing push build of the exact `main` commit, renames the installers, writes `SHA256SUMS.txt` and creates a draft release.
4. Check the draft, publish it, then point the site's download links at the new version.

## Contributing

Bug reports and ideas are welcome in [GitHub Issues](https://github.com/Arittra-Bag/UsageHarbor/issues). If a tool you use is missing from the list above, an issue with where it keeps its logs is the best place to start. For code changes, run `npm test` and the desktop walk from **Build and test** before you open a pull request.

## Related work

[ccusage](https://github.com/ccusage/ccusage) reports usage from the same logs in the terminal. [CodexBar](https://github.com/steipete/CodexBar) shows plan limits in the macOS menu bar. [LiteLLM](https://github.com/BerriAI/litellm) and [Helicone](https://github.com/Helicone/helicone) are gateways with budgets that run as a server or in the cloud. Usage Harbor puts log import, API-priced cost with cache detail, and a local budget relay in one desktop app for macOS, Windows and Linux.

## License

[MIT](LICENSE)
