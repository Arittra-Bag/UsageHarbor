# Per-folder limit checks

## Status

Accepted.

## Context

A single opt-in checks only the default account. Added folders can hold separate accounts.

## Decision

Keep the default switch and add a separate, off-by-default check permission to each added folder. Run the existing local app-server with that folder as its home. Revoking permission stops its running check. Bind permission to the selected directory and stop when it is replaced.

## Consequences

The app does not read login files. The child can use its own login and contact its provider. Results without an account ID are not attributed. Bind the first returned account ID by hash and reject a changed ID until re-enabled. Keep the previous log snapshot for revocation and hide revoked check readings from live limits and planning. Anonymous logs remain folder-scoped and do not trigger account alerts. Existing logs remain available when checks are off.
