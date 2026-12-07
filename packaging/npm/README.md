# Usage Harbor CLI

Local usage reports for [Usage Harbor](https://github.com/Arittra-Bag/UsageHarbor). Start the [desktop app](https://github.com/Arittra-Bag/UsageHarbor/releases/latest) once so it creates its ledger. The CLI requires Node 22.13 or later in the 22.x series, or Node 23.4 or later.

For a local build, see [installation from a source checkout](https://github.com/Arittra-Bag/UsageHarbor#editor-add-ons).

```sh
usage-harbor daily
usage-harbor monthly --tool codex
usage-harbor session --since 2026-12-01 --until 2026-12-07
usage-harbor limits --json
usage-harbor digest --week
usage-harbor help
```

Reports use local dates. Set `USAGE_HARBOR_DATA` to point to a different ledger folder. The weekly digest is saved in the current folder. Add `--html` to save HTML.

Use `usage-harbor mcp` as a local stdio MCP server. The four read-only tools report limits, today's usage, a date range and model totals. They omit account labels and private identifiers. Usage reports name models in the bundled price catalog and combine other models into an anonymous bucket, with the number of affected rows.

SQLite can leave `usage.sqlite-wal` and `usage.sqlite-shm` beside the ledger after a CLI or MCP read. The side files let reports see commits from the desktop app that SQLite has yet to copy into the main ledger file. SQLite handles their cleanup.
