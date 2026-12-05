# Stdio server

## Status

Accepted

## Context

Local clients need read-only usage and limit reports without access to private identifiers.

## Decision

Expose four fixed tools through newline-delimited JSON-RPC over standard input and output. Open the ledger read-only for each call. Return only explicitly selected fields and validate inputs.

## Consequences

Clients launch a local process and must complete initialization before using tools. Account labels are omitted. Usage rows with models outside the bundled catalog are omitted and counted. No network listener or extra dependency is needed.
