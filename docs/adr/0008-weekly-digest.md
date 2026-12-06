# Weekly digest command

## Status

Accepted.

## Context

A portable weekly summary needs a local interface and a privacy boundary.

## Decision

The digest command saves the last completed local Monday to Sunday of aggregate usage in the current directory as Markdown or HTML. It does not overwrite existing files. Settings uses a save dialog and the same read-only query and formatter. An opt-in saves one Markdown file in a chosen folder on the first app start of each week, without overwriting.

## Consequences

The app must have created a ledger. Digests contain aggregate token and priced cost totals and an unpriced call count, without identifying fields. A shared file finalizer explains that token counts are known subtotals.
