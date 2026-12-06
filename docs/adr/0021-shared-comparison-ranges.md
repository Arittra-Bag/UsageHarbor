# Shared comparison ranges

## Status

Accepted

## Context

The ledger and comparison offered the same time ranges through separate lists.

## Decision

Export the ledger range list for main-process validation and send it to the comparison control.

## Consequences

A range change is made in one place. The comparison control preserves its current selection when possible.
