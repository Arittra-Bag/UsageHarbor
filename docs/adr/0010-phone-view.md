# Phone view protocol

## Status

Proposed

## Context

The phone view needs read-only access to local usage without a cloud service.

## Decision

An explicitly enabled HTTP listener binds a user-selected private IPv4 address on a commonly named physical interface, and only accepts peers in its subnet. Interface names cannot prove an interface is physical. A fresh random session token protects a fixed set of GET and HEAD routes. The data route reads monthly aggregates through the read-only query API. Disabling the view closes the listener and invalidates the token.

## Consequences

The link grants access to aggregate usage while the listener runs. HTTP on the local network is unencrypted. The user must trust the network and keep the link private.
