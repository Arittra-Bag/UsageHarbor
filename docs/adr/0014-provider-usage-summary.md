# Provider usage summary

## Status

Accepted

## Context

Limit percentages cannot be pooled without each account's quota capacity.

## Decision

Add per-source logged token and API-equivalent cost totals for the selected range to the report. Show the tightest known account and configured plan prices separately. Incomplete counts, prices or account mappings remain unavailable.

## Consequences

The report computes catalog prices for calls with provider-reported charges. Totals describe stored log entries, not a shared quota or a bill.
