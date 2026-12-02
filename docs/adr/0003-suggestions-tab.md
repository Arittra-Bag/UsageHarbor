# ADR-0003: Suggestions tab for the next session

**Status:** Accepted
**Date:** 2026-12-02
**Deciders:** Project owner

## Context

The owner asked for a Suggestions tab in the sidebar. From the room left in each plan until its next reset, it should say which model to run the session on, whether to use subagents, which model each kind of subagent work should use, and what the whole plan costs in money and in limit share. It should also say when a free reset is available.

Version 2.0 built a narrow form of this. Ask 16 in the 2.0 plan ("a per-project planner: pick providers or auto-pick, model per provider, hours, when to use subagents") was taken as "good idea, kept honest". Decision 7 chose five local rule cards over AI advice and scores, because they spend zero tokens and claim only what logs show. F10 to F13 put those cards on a project page opened from By project: plan headroom with an auto-pick, runway, model mix, subagent handoff and cache waste. The auto-pick (`autoPick` in `desktop/planner.cjs`) names the tool with the most room for the project, the model it spent most on in the last 7 days, and a cheaper model already in use for subagents.

Three things kept it from being the tab asked for.

- Scope. It lives inside one project's sheet, so there is no place to plan a session before picking a project.
- The honesty rule. Logs show cost, usage and limits, not code quality, so the plan ruled out saying which model suits which kind of work. No published source for that advice was in hand.
- Wrong inputs. Until this change every statusline reading went to the default folder's seat, whichever folder's session sent it. On a machine with more than one Claude folder, the default seat could show another account's weekly reading, with a different percent and reset day, and headroom and runway were computed from it. This change ties each reading to the folder in its transcript path.

Research on 2 December changed what is possible. Sources are listed at the end.

- Both vendors now publish role guidance. Claude Code's docs say Sonnet handles most coding tasks well and costs less than Opus, Opus is for complex architectural decisions and multi-step reasoning, and Haiku suits simple subagent tasks. A subagent's model comes from its own `model` field, then `CLAUDE_CODE_SUBAGENT_MODEL`, then the parent's model. Codex's docs describe Astra for demanding work, Sol for everyday work, Terra as fast and Luna for high volume, suggest Luna at high effort for explorers and Sol at medium for reviewers, and publish credits per million tokens for each model.
- Codex banked resets can be read. `codex app-server` answers `account/rateLimits/read` with `rateLimitResetCredits` (how many, which type, when each expires). Codex makes that call with its own login, so the app still reads no credential, and the opt-in Codex check already talks to the app-server.
- Claude free resets cannot be read. Anthropic offers five-hour, weekly and Fable resets from time to time, redeemed with "Reset for free" in Settings > Usage on the web, desktop and mobile apps. The help page says the button is not available in Claude Code, and the statusline sends only `five_hour`, `seven_day` and `spend_limit`.
- No rival we found recommends a main model and subagent models from the limits left.

## Decision

Add a Suggestions tab to the sidebar. It plans the next session from local data and a small role table taken from the vendors' docs. It spends zero tokens, sends nothing, and never starts or switches a tool.

For each tool with a plan, it shows:

1. Room left in each window and the time until it resets, per seat, from the existing headroom and runway math.
2. A main model for the session. The role table gives the documented default, and the pick moves to a cheaper documented model when the room left will not carry a usual session.
3. Subagents, yes or no, from the existing handoff card, with a model for each kind of work: research and search, architecture and planning, implementation, and review. Every row links the doc it comes from. Where a doc is silent, the row says the mapping is the app's own.
4. The estimated cost of the plan at API prices and the share of each window it would use at the past pace, from the cost to limit link the planner already measures.
5. Resets. For Codex, the count and expiry from the opt-in check. For Claude, one line saying free resets, when offered, are in Settings > Usage on claude.ai and the desktop app, which this app cannot see. For Copilot CLI, one line saying its allowance comes back at the monthly reset, and that more room before then takes a plan upgrade or a budget for extra usage.
6. Settings to copy: `/model` for the session, a `model:` line for a subagent definition, and the Codex config keys. Each Copy button says Copied for a moment, as elsewhere in the app.
7. A prompt to copy beside the settings. It says where each limit stands and when it resets, and asks the agent for a model per kind of subagent work, which is the one choice an agent makes itself. Codex takes a full model id and effort in a spawn request, and Copilot CLI a full id when a subagent starts. Claude Code's Agent tool takes only an alias, so the Claude Code card adds `ANTHROPIC_DEFAULT_*_MODEL` pins for `settings.json` that hold each alias on the version shown.

Every setting line names a full model id, such as `claude-sonnet-5-5`, never an alias. An alias follows the provider's newest model and differs by provider (on Bedrock `sonnet` is Sonnet 4.5), so a line with one could run a version other than the one shown. The one exception is the Claude Code prompt, which names subagent models by alias because the Agent tool takes nothing else, and the pins in item 7 hold each alias on the version shown. Each role row shows the list price of its exact version from the price list, with any long prompt tier, and the tab says when that list was updated and can update it. Context windows come from each tool's own docs, with a source link and check date, not from the price list: the list gives the API maximum, and a tool can start lower, as Codex starts GPT-6.2 Sol at 500K of its 1M. Copilot CLI bills tokens in AI credits at its own per-token prices. They matched the list for every Copilot row on 2 December, and a test holds GitHub's figures so a list that drifts from them fails. A reset six or more days away names its date, since Copilot's resets monthly and a weekday alone could mean several days.

It stays quiet when data is thin, as the auto-pick does today.

## Options considered

### Option A: Keep the project sheet

| Dimension | Assessment |
| --- | --- |
| Complexity | None. It ships today |
| Cost | Zero tokens |
| Honesty | High. It claims only what logs show |
| Fit to the ask | Low. No session plan, no roles, no resets |

**Pros:** nothing to build or keep current.
**Cons:** hidden in By project, and the role advice the owner asked for is missing.

### Option B: A Suggestions tab from local data and a sourced role table (chosen)

| Dimension | Assessment |
| --- | --- |
| Complexity | Medium. A new view, a role table, one more field from the Codex check |
| Cost | Zero tokens, nothing sent |
| Honesty | High while every role row cites its doc and the app's own mappings are labelled |
| Fit to the ask | High, except Claude resets, which no local source holds |

**Pros:** answers the owner's question in one place, reuses the planner math, and no rival offers it.
**Cons:** the role table goes stale when a vendor renames a model or changes its guidance.

### Option C: Ask a model to write the advice

| Dimension | Assessment |
| --- | --- |
| Complexity | Medium |
| Cost | Tokens on every visit |
| Honesty | Low. The answer cannot be checked against a source |
| Fit to the ask | High on paper |

**Pros:** free text, any question.
**Cons:** breaks the zero-token promise, needs a key or a login, sends usage data out, and decision 7 already ruled it out.

## Trade-off analysis

B keeps the promises of 2.0 (no login read, zero tokens, nothing sent) and adds the one thing logs cannot give, which model fits which work, in the vendors' own words instead of a guess. The price is a table to keep current. A stale row costs little, because each row shows its source and the date it was checked, and the daily price list refresh already notices new model ids. C answers more but gives up the product's core promise. A is honest but does not answer the question.

## Consequences

- Easier: one tab answers what to run next, on which model, with or without subagents, and how much of each limit it will use.
- Easier: Codex users see banked resets before they run out.
- Harder: the role table needs a check whenever a vendor ships a model or changes its docs.
- Harder: Claude resets stay out of view until Anthropic puts them in a local file or the statusline.
- Revisit: when the statusline sends per-model weekly windows or reset offers, and when the planner's tie margin and 100k context mark have real data behind them.

## Action items

1. [x] Tie each statusline reading to the folder that sent it, so headroom and runway use the right account (this change).
2. [x] Mock the tab in the design canvas, light and dark, and agree it with the owner.
3. [x] Write the role table with a source link and a check date per row, and a test that every row has both.
4. [x] Read `rateLimitResetCredits` in the opt-in Codex check and store it like other readings, with a fixture test.
5. [x] Build the tab with unit tests, a window walk step and a screen reader pass.
6. [x] Amend decision 7 and F10 to F13 in the plan doc once the owner accepts this record.

## Sources

- Claude limit resets: https://support.claude.com/en/articles/17007452
- Claude Code statusline fields: https://code.claude.com/docs/en/statusline
- Claude Code costs and model guidance: https://code.claude.com/docs/en/costs
- Claude Code subagent models: https://code.claude.com/docs/en/sub-agents
- Claude Code aliases, pins, context windows and version needs: https://code.claude.com/docs/en/model-config
- Claude API prices, checked against the price list on 2 December: https://platform.claude.com/docs/en/about-claude/pricing
- OpenAI API prices, checked against the price list on 2 December: https://developers.openai.com/api/docs/pricing
- Codex banked resets: https://help.openai.com/en/articles/20001498-how-banked-codex-resets-work
- Codex rate limit response: https://github.com/openai/codex/blob/main/codex-rs/app-server-protocol/schema/typescript/v2/GetAccountRateLimitsResponse.ts
- Codex models and credits: https://learn.chatgpt.com/docs/models.md and https://learn.chatgpt.com/docs/pricing.md
- Codex subagents: https://learn.chatgpt.com/docs/agent-configuration/subagents.md
- Copilot CLI model ids, built-in agents and subagent model precedence: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference
- Copilot CLI session and default model, and models for subagents: https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/choose-a-model
- Copilot context windows: https://docs.github.com/en/copilot/reference/ai-models/supported-models
- Copilot per-token prices in AI credits: https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing
- Copilot monthly allowance and its reset: https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/billing
