# Comparison model pins

## Status

Accepted

## Context

People may want to compare a priced model that is not included automatically.

## Decision

Save up to ten distinct priced model IDs in `compareModels`. The main process validates each ID against current catalog and override prices. Unknown saved values fall back to no pins. A custom-price model can be pinned even if it is absent from the catalog.

## Consequences

The picker follows current prices. Removing a price can make a saved selection unavailable. The comparison still uses current overrides for each request.
