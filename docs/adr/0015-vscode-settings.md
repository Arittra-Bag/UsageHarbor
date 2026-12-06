# VS Code CLI discovery and settings

## Status

Accepted.

## Context

The editor may not inherit the shell PATH, and users need a refresh choice.

## Decision

Search common local CLI locations in order. Offer a CLI path override and four named refresh intervals in VS Code settings, defaulting to discovery and three minutes.

## Consequences

Settings changes take effect immediately. A missing CLI exposes a settings action. The extension runs no installer and makes no network requests.
