# Usage Harbor

Usage Harbor is a desktop ledger for OpenAI API traffic. It meters requests from local clients that support an OpenAI-compatible HTTP endpoint and a custom bearer token. The app keeps the upstream API key in local, OS-encrypted storage and records request metadata and reported token counts in SQLite.

## Install

Installer availability and checksums are listed under [GitHub Releases](https://github.com/Arittra-Bag/UsageHarbor/releases). The build matrix targets these files:

| Platform | Installer | Architecture |
| --- | --- | --- |
| macOS | Disk image (.dmg) | Apple Silicon and Intel |
| Windows | NSIS setup (.exe) | Arm64 and x64 |
| Ubuntu 22.04 or later | Debian package (.deb) | Arm64 and amd64 |

End users install the appropriate package without Homebrew, Node.js, or Python. Ubuntu needs a running GNOME libsecret or KWallet-compatible credential store to save API keys. The app declines to save keys when Electron selects its unencrypted Linux fallback. CI artifacts are for testing. Public distribution should use signed installers where required by the operating system.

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
- **Next 7 days** appears after 56 days of history. It shows 7 x the mean daily cost and a range from Cantelli's inequality, `7m +/- sqrt(39) s sqrt(7 + 49/n)` with n = 56. In simulations of steady, heavy-tailed, idle-heavy and multi-week bursty spending, the range held the actual next 7 days at least 95.9% of the time. With 14 to 28 days it fell to 89 to 92% for bursty usage, which is why it waits for 56 days.
- OpenAI Billing remains the source of truth for available API credit. This app does not automate logged-in billing pages or apply a spending cutoff. Clients configured for the relay make real billable OpenAI requests.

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

## Related work

[Meterline](https://github.com/apolonuss/meterline) and [LLM Meter](https://github.com/ChenMiaoi/llm-meter) also meter local LLM API traffic. [Token Monitor](https://github.com/Javis603/token-monitor) reads the local logs of AI coding tools instead, so it needs no setup but sees only tools that write usage logs. Usage Harbor meters scripts, SDKs and any client you route through it. [LiteLLM](https://github.com/BerriAI/litellm) and [Helicone](https://github.com/Helicone/helicone) provide broader gateway and observability options. Usage Harbor focuses on native desktop installation, per-client tokens and a prompt-free metadata ledger.
