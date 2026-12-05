# Read-only query and command line interface

## Status

Accepted.

## Context

Reports need a local interface that can be shared by command line tools without changing the ledger.

## Decision

Open the existing ledger read-only and expose daily, monthly, session and limit queries. Dates use the local time zone. The command line emits tables or JSON and uses the same limit calculation as the Overview.

## Consequences

Readers need a ledger already created by the app. The query contract is a public interface that future consumers must preserve.
