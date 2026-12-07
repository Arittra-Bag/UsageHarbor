# Server filters for local reports

## Status

Accepted.

## Context

The ledger stores a shared account label for extra local folders and synced servers. Removing a source keeps its usage, while Settings keeps labels for currently configured sources.

## Decision

Match `--server <label>` and MCP `server` against exact current server labels. The reserved selector `local` includes rows without a label, `default` and currently added local folders. A configured server takes precedence if labels collide. Unknown selector values return CLI exit 2 or MCP invalid arguments. Named limits reports use the saved quota readings for that server.

Filtered CLI JSON and MCP results report an `excluded` count and reason for calls with removed or unknown labels within the report scope. Command-line tables and filtered digest files show the same disclosure. Excluded session summaries have a separate count when present. When servers are configured, an unfiltered weekly digest groups usage under local, configured server labels and **Removed or unknown** when applicable.

## Consequences

Existing label attribution follows the current owner if a name is reused. A durable origin field would allow future reports to distinguish that history. Report readers keep the typed labels separate from internal mirror IDs.
