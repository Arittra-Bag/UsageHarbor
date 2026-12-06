# Codex check frequency

## Status
Accepted

## Context
Opted-in account checks need to follow recent use and limit pressure without starting a process too often.

## Decision
Save `codexCheckEvery` as `auto`, `15min`, or `hour`, defaulting unknown values to `auto`. Auto checks every five minutes at 90% used, every fifteen minutes after recent use or the first alert threshold, and hourly otherwise. Battery power sets a fifteen-minute minimum. Consent remains per account.

## Consequences
Existing settings need no migration. Checks remain limited to opted-in accounts and the open window, and the polling timer can delay a due check by up to five minutes.
