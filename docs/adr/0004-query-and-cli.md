# Read-only query and command line interface

## Status

Accepted.

## Context

Reports need a local interface that can be shared by command line tools without changing the ledger.

## Decision

Open the existing ledger read-only and expose daily, monthly, session and limit queries. Dates use the local time zone. The command line emits tables or JSON and uses the same limit calculation as the Overview. Token counts are known subtotals. Daily rows add missing-count markers for input, cached and output, and monthly rows carry the input and output markers. An absent marker means no records lack that count. Positive known cache-write, one-hour cache-write and reasoning subtotals are optional components, not extra tokens. They may be incomplete, and an absent component does not establish zero. One-hour and total cache-write subtotals can differ when data is partial. Reject unsafe token sums and non-finite costs instead of emitting inaccurate reports.

## Consequences

Readers need a ledger already created by the app. The query contract is a public interface that future consumers must preserve.
