# Install channels

## Status

Accepted

## Context

The CLI needs its ledger readers and the app releases provide platform installers.

## Decision

Package the CLI and its local runtime files for npm. Prepare winget and Homebrew manifests against versioned release assets. Fill their hashes from the release checksum file before submission.

## Consequences

Package maintainers must prepare and verify manifests for each release. The channels are not published by this change. Scoop remains out of scope until its installer can be isolated and verified.
