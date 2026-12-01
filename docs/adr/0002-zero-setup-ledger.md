# Zero-setup ledger from local logs, pass-through relay, no keychain

**Status** Accepted for 1.0.4. Supersedes the key storage and client token parts of 0001.

**Context** In 1.0.3 a new user saw almost nothing. Usage appeared only after they pasted a project key, created a local token and changed each tool's base URL. Subscription tools such as Codex with a ChatGPT sign-in and Claude Code never passed through the relay. On macOS the key store asked for the login password at launch, because ad hoc signed updates change the app's code identity. Claude Code, Codex and OpenCode already log token usage on disk, and Claude Code deletes its logs after 30 days by default.

**Decision**

- Import usage from Claude Code, Codex and OpenCode logs in a worker thread, incrementally, read only. The main process stays the only database writer and stores rows and file offsets in one transaction.
- Price every row when it is stored, from a trimmed LiteLLM price list bundled with the app and refreshed daily, with user overrides. Reprice all rows when prices change.
- Deduplicate across sources with global ids: the Anthropic message id and the OpenAI response id. A later row only fills project, branch and session.
- The relay forwards the caller's own credentials for OpenAI (`/v1`) and Anthropic (`/anthropic/v1`). It stores no key and retires `uh_` tokens with a 401 that explains the change. Daily limits apply per app, named by header or User-Agent.
- Store the optional OpenAI admin key in a file readable only by the user, or read it from `OPENAI_ADMIN_KEY`. Never call the OS keychain.
- Keep running in the menu bar or tray when the window closes on macOS and Windows.

**Consequences** Most users see numbers on first launch with no setup. Costs for subscription tools are API-priced value, not a bill. A same-user process can read the admin key file, which matches how command line tools store tokens. Tools rerouted to the relay still need the app running, so the app never rewires them on its own. Official Anthropic billing sync waits for Anthropic's newer analytics API.
