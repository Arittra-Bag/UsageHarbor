# Server plan limits

## Status
Accepted

## Context
Mirrored Codex logs can contain quota readings. A server's quota needs its own Plan limits row and alerts without being assigned to a local account.

## Decision
Store normalized quota windows and observation times under `server:<source>:<server-id>` in the existing `limits` and `limit_history` tables. The desktop uses configured server labels for rows and the same source and server IDs for alert deduplication.

## Consequences
The database needs no migration. Existing mirrors are read once to recover available quotas. Local account mapping, plan spend, account checks, session switching, and shared reports continue using their existing inputs.
