# Headless server view

## Status
Accepted

## Context
People with SSH access want to view a server's usage without running Electron or copying tool logs to a desktop.

## Decision
Add the release-checkout command `node cli/usage-harbor.cjs serve [--port 8765] [--every 10m] [--lan]`. Use the existing importer worker, a separate local ledger and the token-protected phone page. Listen on loopback for SSH forwarding by default, or on one private IPv4 address when explicitly requested.

## Consequences
The release checkout supplies the importer, phone page and price catalog. The default connection relies on the user's SSH access and the session link. LAN mode serves the same data over unencrypted HTTP to peers on the selected subnet that hold the link.
