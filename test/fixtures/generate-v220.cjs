// Run with the v2.2.0 checkout path and an output filename to recreate the synthetic ledger.
const { openLedger } = require(require('node:path').resolve(process.argv[2], 'desktop/ledger.cjs'));
const file = process.argv[3];
const ledger = openLedger(file);
const row = (extId, source, at, model, project, session, cost) => ({ extId, source, at, model, project, session, provider: 'example', client: source, endpoint: source, status: 200, input: 1000, cached: 100, output: 200, knownCost: cost });
ledger.commitImport({ rows: [row('fixture-1', 'claude-code', '2026-12-01T10:00:00.000Z', 'model-a', 'feature-a', 'session-1', 1), row('fixture-2', 'claude-code', '2026-12-02T10:00:00.000Z', 'model-b', 'sample-repo', 'session-2', 2), row('fixture-3', 'codex', '2026-12-02T11:00:00.000Z', 'model-a', 'feature-b', 'session-3', 3)], states: { 'claude:/synthetic/sample-repo/.claude/worktrees/feature-a/session-1.jsonl': { offset: 100 }, 'codex:/synthetic/sample-repo/.codex/worktrees/feature-b/session-3.jsonl': { offset: 200 }, 'claude:/synthetic/sample-repo/session-2.jsonl': { offset: 300 } } });
ledger.close();
