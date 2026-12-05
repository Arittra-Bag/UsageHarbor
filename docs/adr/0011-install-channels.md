# Install channels

## Status

Accepted

## Context

The CLI needs its ledger readers and the app releases provide platform installers.

## Decision

Package the CLI and its local runtime files for npm. Prepare Scoop, winget and Homebrew manifests against versioned release assets. Fill their hashes from the release checksum file before submission.

## Consequences

Package maintainers must prepare and verify manifests for each release. The channels are not published by this change. The Scoop manifest extracts the installer payload without running the installer. Scoop installs use Scoop for updates. The extraction lifecycle needs verification on Windows.
