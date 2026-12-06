# Editor status bar

## Status

Accepted.

## Context

The editor needs to show local limit data without accessing the ledger itself.

## Decision

The extension runs the existing CLI limits JSON command periodically and shows the highest reported finite percentage. It labels estimated, stale and incomplete results.

## Consequences

The extension discovers the CLI in common install locations or uses a user-provided path. The refresh interval is configurable. The extension inherits the CLI's local data and freshness limits and makes no network requests.
