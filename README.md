# Usage Harbor

Usage Harbor is a desktop ledger for OpenAI API traffic. It meters requests from local clients that support an OpenAI-compatible HTTP endpoint and a custom bearer token. The app keeps the upstream API key in local, OS-encrypted storage and records request metadata and reported token counts in SQLite.

## Install

Installer availability and checksums are listed under [GitHub Releases](https://github.com/Arittra-Bag/UsageHarbor/releases). The build matrix targets these files:

| Platform | Installer | Architecture |
| --- | --- | --- |
| macOS | Disk image (.dmg) | Apple Silicon and Intel |
| Windows | NSIS setup (.exe) | Arm64 and x64 |
| Ubuntu 22.04 or later | Debian package (.deb) | Arm64 and amd64 |

End users install the appropriate package without Homebrew, Node.js, or Python. Ubuntu needs a running GNOME libsecret or KWallet-compatible credential store to save API keys. The app declines to save keys when Electron selects its unencrypted Linux fallback. CI artifacts are for testing.

### First launch

The installers are not yet signed by Apple or Microsoft, so each system asks once. Check the file against `SHA256SUMS.txt` from the release first.

- **macOS**: drag Usage Harbor to Applications and open it. macOS blocks it once. Open **System Settings → Privacy & Security**, click **Open Anyway**, and confirm with your password. On macOS 15 and later, right-click → Open no longer skips this step. The disk image window shows the same three steps, and on a Mac the download page has an **Open Privacy & Security** button that jumps straight to the right settings page. [Apple guide](https://support.apple.com/en-us/102445)
- **Windows**: if SmartScreen shows "Windows protected your PC", click **More info**, then **Run anyway**.
- **Ubuntu**: no extra step.

### Microsoft Store package

CI also builds Store packages (`UsageHarbor-<version>-Windows-Store-<arch>.appx`, x64 and Arm64). The Store re-signs packages it accepts, so Store installs show no SmartScreen warning and need no certificate. To submit:

1. Create a free individual account at [storedeveloper.microsoft.com](https://storedeveloper.microsoft.com) and reserve the app name in Partner Center.
2. Copy **Package/Identity/Name**, **Package/Identity/Publisher** and **Package/Properties/PublisherDisplayName** from the app's **Product identity** page.
3. Save them as repository variables `MSIX_IDENTITY_NAME`, `MSIX_PUBLISHER` and `MSIX_PUBLISHER_DISPLAY_NAME`.
4. Run the **Installer builds** workflow, download the `usage-harbor-windows-store` artifact and upload both packages in a Partner Center submission.

Without those variables the packages use a placeholder identity. They prove the build works but the Store rejects them.

## Connect a client

1. Open **Settings**, paste an OpenAI project API key, and save.
2. In **Connected clients**, create a named token. Copy it immediately, or revoke it and create another.
3. Use the app's displayed base URL as the client endpoint and the local client token as its API key. Keep the desktop app running.

For clients using the OpenAI Python or Node SDK, set these variables for that client process:

```sh
export OPENAI_BASE_URL=http://127.0.0.1:8766/v1
export OPENAI_API_KEY='your-local-client-token'
```

Replace the token placeholder and quote its value. Use your normal client command after setting the variables. The project key belongs in Usage Harbor only. Windows PowerShell uses `$env:OPENAI_BASE_URL` and `$env:OPENAI_API_KEY`.

OpenCode v2 can use a named OpenAI provider with a local credential sourced from an environment variable. Set `USAGE_HARBOR_TOKEN` before launching its service and select the configured model. Preserve existing providers and settings when merging this example. [OpenCode provider configuration](https://opencode.ai/docs/providers/)

```json
{
  "providers": {
    "usage-harbor": {
      "name": "Usage Harbor",
      "package": "@opencode/ai/providers/openai",
      "env": ["USAGE_HARBOR_TOKEN"],
      "settings": {
        "baseURL": "http://127.0.0.1:8766/v1",
        "transport": "http",
        "encoding": "none"
      },
      "models": {
        "gpt-6-luna": { "name": "GPT-6 Luna" }
      }
    }
  }
}
```

Codex reads custom providers from the user-level `~/.codex/config.toml`. It ignores provider settings in a project-local `.codex/config.toml`. Set `USAGE_HARBOR_TOKEN` in the shell that starts Codex, then add or merge this provider. Keep `supports_websockets = false`, because the relay accepts HTTP and server-sent events only. [Codex configuration reference](https://developers.openai.com/codex/config-reference)

```toml
model = "gpt-6-luna"
model_provider = "usage-harbor"

[model_providers.usage-harbor]
name = "Usage Harbor"
base_url = "http://127.0.0.1:8766/v1"
env_key = "USAGE_HARBOR_TOKEN"
wire_api = "responses"
supports_websockets = false
```

Codex CLI 0.171.0 and OpenCode 2.4.2 were checked against the relay with a stubbed upstream. Each run sent `POST /v1/responses` over HTTP and produced a ledger row with token counts.

Select a model available to your OpenAI project. This relay supports HTTP model discovery, Responses creation, Chat Completions and Embeddings, including server-sent events. Streaming Chat Completions needs `stream_options.include_usage` for token counts. Requests with missing counts show unknown usage. Clients with a locked endpoint, hosted execution, subscription sign-in, or WebSocket transport can fall outside this capture.

Other `GET`, `POST` and `DELETE` calls under `/v1`, such as retrieving a stored response, files, batches or model details, pass through to OpenAI unmetered. The ledger records their path, status and duration without token counts, so retrieving a response never counts its tokens twice. Query strings are forwarded but not stored. Organization endpoints stay blocked because they need an Admin key. Uploads larger than 10 MB are rejected.

Any local client token can reach every `/v1` endpoint your project key allows. To narrow that, give Usage Harbor a restricted project key with only the permissions your clients need. [Choose key permissions](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform)

## Understand the numbers

- Local activity counts requests sent through this relay by client and model. The ledger stores timestamps, model and endpoint, status, duration and token counts. It does not store prompts, completions, tool payloads, response headers, or upstream keys.
- An optional organization Admin key lets **Refresh now** retrieve official usage and spend for the last seven UTC calendar days. You can scope the report to a project. The official totals and local calls cover different populations and periods. The app cannot allocate an invoice charge to each captured request.
- **Settings → Model prices** lists every model the ledger has seen. Enter USD per 1M input, cached input and output tokens from your OpenAI pricing page to see estimated cost per request, per client and for the last seven days. Cost is computed when the ledger is read, so changing a price re-prices past calls. Models without a price show unknown cost.
- **Insights** use the same prices over the last seven days. Top 80% marks the fewest models and clients that make up 80% of priced cost (Pareto). Prompt caching shows the cached share of input and the amount saved against full input prices. Same tokens, other prices re-prices the costliest model's recorded tokens at each other priced model. It does not measure output length or answer quality on that model, so it is not a switch recommendation. Routing research such as FrugalGPT and RouteLLM needs prompts and quality labels, which this app never stores.
- **Next 7 days** estimates spend from the previous 56 full UTC days, starting with priced activity. Calls with usage in that window must all have enough token and price data to calculate cost. Idle days count as zero. The range is an estimate, and actual spend may fall outside it.
- **Daily caps** can be set per client in **Connected clients**. Before forwarding a Responses, Chat Completions or Embeddings call, the relay adds up that client's priced spend over the last 24 hours. At or above the cap it refuses the call with HTTP 429 (`type: insufficient_quota`, `code: usage_harbor_budget`, and `x-should-retry: false` so the OpenAI SDKs do not retry). The app shows a desktop notification once per breach. Calls to models without a price are not counted. A call already running can finish past the cap, and the check reuses each client's spend for up to a second, so the cap can act up to a second late. Other `/v1` calls are not capped. Measured on loopback with 100,000 recorded calls and a cap set, the relay adds about 0.16 ms at p50 and 0.24 ms at p95.
- OpenAI Billing remains the source of truth for available API credit. This app does not automate logged-in billing pages or set an account-wide spending limit. Clients configured for the relay make real billable OpenAI requests.

The relay binds to IPv4 loopback. Do not expose port 8766 on a network or through a tunnel. Revoke a client token if shared accidentally. App data is stored under the operating system's application data directory.

## Build and test

Development requires Node 22.12 or newer. Users of packaged installers do not need a development runtime.

```sh
npm ci
npm test
npm start
npm run package -- --publish never
```

The installer workflow runs on native runners for each platform and architecture. For the landing page, use the `site` directory as the Vercel project root with framework preset **Other**. The static site does not process credentials or metered requests.

### Release

1. In a pull request, bump `version` in `package.json` and `package-lock.json` and add `docs/releases/<version>.md`.
2. Merge it. Wait for the **Installer builds** push run on `main` to pass. It builds and smoke-tests all six installers, including upgrades from an earlier release.
3. Run **Publish release** from `main` with that run's id: `gh workflow run release.yml -f run_id=<id>`. It checks that the run is a passing push build of the exact `main` commit, renames the installers, writes `SHA256SUMS.txt` and creates a draft release.
4. Check the draft, publish it, then point the site's download links at the new version.

## Related work

[Meterline](https://github.com/apolonuss/meterline) and [LLM Meter](https://github.com/ChenMiaoi/llm-meter) also meter local LLM API traffic. [Token Monitor](https://github.com/Javis603/token-monitor) reads the local logs of AI coding tools instead, so it needs no setup but sees only tools that write usage logs. Usage Harbor meters scripts, SDKs and any client you route through it. [LiteLLM](https://github.com/BerriAI/litellm) and [Helicone](https://github.com/Helicone/helicone) provide broader gateway and observability options. Usage Harbor focuses on native desktop installation, per-client tokens and a prompt-free metadata ledger.
