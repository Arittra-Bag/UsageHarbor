# CLI report output and errors

## Status

Accepted.

## Context

The CLI serves both people reading tables and integrations consuming JSON. Reports can run while the desktop app is writing to the ledger.

## Decision

Show a short limits table with the provider, account, window, usage and reset time. Preserve every field in `limits --json`. Sort CLI monthly rows by month and tool in both formats.

Use exit code 2 for invalid commands and flags. Operational failures use exit code 1, with plain messages for damaged or unreadable SQLite data and an existing weekly digest. Hide only the SQLite experimental warning during CLI and MCP report opens.

Open the ledger read-only using SQLite's normal write-ahead log handling. Keep the MCP initialization sequence.

## Consequences

Scripts that consume the limits table can use `limits --json` for the full record. SQLite can leave its WAL and SHM side files beside the ledger. This lets reports see recent commits safely while the desktop app is open.
