# Provider usage summary

## Status

Accepted

## Context

Limit percentages cannot be pooled without each account's quota capacity.

## Decision

Add per-source logged token and API-equivalent cost totals for the selected range to the report. Show the tightest known account and configured plan prices separately. Incomplete counts or account mappings remain unavailable. Show the known cost subtotal and count calls without a price.

## Consequences

The report sums stored call costs, including provider-reported charges and current prices or overrides after repricing. Totals describe stored log entries, not a shared quota or a bill. Some sources record unreported cache counts as zero, so the cost remains an estimate.
