# ADR-0005: Session spend warning

**Status:** Accepted

## Context

A session can exceed a chosen amount between cost readings. The statusline bridge reports a cost and session identifier, but its pending file can be replaced by another session.

## Decision

Offer an opt-in per-folder PostToolUse and PostToolUseFailure hooks with a user-set amount. Keep the last observed cost keyed by hashed folder and session identifiers. Use the bundled Electron executable in Node mode to read only that session's cost. It requires Claude Code v2.1.295 or later and shows warnings in the statusline when it refreshes. After a tool runs, an async hook also tells Claude once per session and amount, on Claude's next turn. Claude Code does not show an async hook's notice to the user, so the statusline is the only place the user sees the warning. If no tool runs and the statusline does not refresh, it cannot warn. Unknown costs produce no warning. Uses the last known cost, so it can warn late. It never stops a session. Off by default and opt-in.

## Consequences

The statusline bridge is needed to collect readings. Turning the bridge off also removes its warning hook. The hook edits settings with a backup and can be removed without changing other hooks. Hook errors do not block the session. The hook validates the config file name, location, file identity, size and settings-folder identity. The local caller controls the app-data root, so those checks are not an authorization boundary. Settings changes are checked immediately before replacement or deletion. An external editor can still change the file after the check because portable file operations do not provide compare-and-swap.
