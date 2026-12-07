# Remote server sync pace

## Status
Accepted

## Context
One shared timer contacts every added server at once, even when a server rarely produces logs.

## Decision
Store `serverSyncEvery` in `settings.json` as `auto`, `5min`, `30min`, `hour`, or `manual`. Use Auto for missing or unknown values. Auto waits five minutes after a sync copies files and thirty after a quiet or failed sync. Each server waits from its own completion, and a new setting starts a fresh wait for idle servers.

## Consequences
Existing settings need no migration. Auto and fixed intervals keep the startup sync. Manual waits for Sync now. Testing and adding a new server still starts its first copy. Up to four server copies run at once, and repeat requests share the same sync.
