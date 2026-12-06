# Phone view protocol

## Status

Proposed

## Context

The phone view needs read-only access to local usage without a cloud service.

## Decision

An explicitly enabled HTTP listener binds a user-selected private IPv4 address, and only accepts private peers in its subnet. Contiguous masks from /8 through /30 are accepted. Private subnets can include VPNs or routed networks. A fresh random session token protects a fixed set of GET and HEAD routes. The data route reads limits and current day and month aggregates through the read-only query API. Account labels and identifiers are excluded. Disabling the view closes the listener and invalidates the token.

## Consequences

The link grants access to aggregate usage while the listener runs. HTTP on the local network is unencrypted. The user must trust the network and keep the link private.
