# Provider status checks

## Status

Accepted

## Context

People want incident indicators beside provider limits. Status checks must be optional and must not send usage data.

## Decision

When enabled, the main process reads the Claude Code and GitHub Copilot components from their cleared status APIs. Requests use fixed HTTPS URLs, reject redirects, time out, cap response size and run no more than once per 15 minutes per host. A 429 response can extend that interval. Only an incident indicator for a source used in the last seven days reaches the window.

## Consequences

The status services see the request and network address. An unavailable or missing component has no indicator. The OpenAI status API is excluded pending legal clearance.
