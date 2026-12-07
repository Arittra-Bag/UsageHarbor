# Server database mirror replacement

## Status

Accepted.

## Context

A server can update a SQLite database and its companions during a transfer. Importers need a complete group, and an interrupted replacement needs to preserve the previous copy.

## Decision

Keep each database and its companions under the existing `remote/<host>` mirror. Compare the file set, sizes and `cksum` results before and after `tar`. Check the staged group with SQLite opened read only in a worker.

Wait for the active import to finish before replacing a group. In the mirror's `.incoming-*` folder, install `publishing.json` before moving any files. It records the relative database path and the existing members. Move the old members aside, put the staged group in place, then remove the journal.

## Consequences

Recovery restores the previous group when a replacement journal remains. Routine cleanup clears staging, and **Remove** deletes the whole server mirror. The mirrors can contain raw transcripts. The usage database continues to store the existing usage metadata only.
