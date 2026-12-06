# Run-out warning choices

## Status

Accepted.

## Context

A run-out alert needs a choice of how far ahead of a reset it should warn.
The existing setting is a boolean in the app's settings file.

## Decision

Replace it with `runOutWarning`: `off`, `auto`, or `early`.
Auto warns at least 10% of the window before reset, and early at 25%.
Read the old true value as auto and false as off. Unknown values use auto.

## Consequences

The app keeps the saved off choice on upgrade and checks choices in the main process.
A window needs a known duration before a warning can be calculated.
