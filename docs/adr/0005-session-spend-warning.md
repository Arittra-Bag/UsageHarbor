# ADR-0005: Session spend warning

**Status:** Accepted

## Context

A session can exceed a chosen amount between cost readings. The statusline bridge reports a cost and session identifier, but its pending file can be replaced by another session.

## Decision

Offer an opt-in per-folder PreToolUse hook with a user-set amount. Keep the last observed cost keyed by hashed folder and session identifiers. Use the bundled Electron executable in Node mode to read only that session's cost. Unknown costs produce no warning. Uses the last known cost, so it can warn late. It never stops a session. Off by default and opt-in.

## Consequences

The statusline bridge and a running app are needed to collect readings. A session whose reading was replaced before the app saw it remains unknown. The hook edits settings with a backup and can be removed without changing other hooks. Hook errors do not block the session.
