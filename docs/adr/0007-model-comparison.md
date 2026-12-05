# Model price comparison interface

## Status

Accepted

## Context

A historical comparison needs token counts and current prices without exposing stored log details to the renderer.

## Decision

The named `model-comparison` IPC accepts only 1, 7, 30 or 90 days. It returns per-model estimated costs and counts of included and excluded rows. The main process prices individual complete calls with the existing catalog and overrides. Session snapshots and rows without complete input and output counts are excluded. The ledger is read in bounded batches, calculations yield to the event loop, and the window displays results in pages. A ledger change during reading discards the comparison and asks the user to retry.

## Consequences

The result is a partial price comparison when rows are excluded. It does not measure model quality. Large histories still take time to calculate, but the calculation yields while it runs.
