# GNOME extension preferences

## Status
Accepted

## Context
The indicator needs a CLI path override and a choice of refresh intervals.

## Decision
Store these preferences in a GNOME GSettings schema and expose them in extension preferences. The default path is automatic and the default interval is five minutes.

## Consequences
The extension schema must be compiled when installed. Unknown intervals fall back to five minutes.
