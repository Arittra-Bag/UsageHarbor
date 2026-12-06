# Model price comparison interface

## Status

Accepted

## Context

A historical comparison needs token counts and current prices without exposing stored log details to the renderer.

## Decision

The named `model-comparison` IPC accepts only 1, 7, 30 or 90 days. It returns per-model estimated costs and counts of included and excluded rows. The main process groups complete calls by price tier and cache shape, then prices them with the existing catalog and overrides. Session snapshots and rows without input, output, cache read or total cache write counts are excluded. When input is zero, missing cache components are treated as zero. A positive cache write also needs its one-hour split. Rows with invalid token counts, cache counts exceeding input or one-hour writes exceeding total writes are excluded. The ledger is read in bounded batches, calculations yield to the event loop, and the window displays results in pages. A ledger change during reading discards the comparison and asks the user to retry.

## Consequences

The result is a partial price comparison when rows are excluded. Sources can record unreported cache counts as zero, so the result remains an estimate. It does not measure model quality. Large histories still take time to calculate, but the calculation yields while it runs.
