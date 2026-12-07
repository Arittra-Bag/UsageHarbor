"use strict";

const { NOTES } = require("./roles.cjs");

// The documented tool windows. Codex lists larger configured windows too, but the ledger has no session setting.
const WINDOWS = [
  ["claude-code", "claude-haiku-5-5", 1_000_000],
  ["claude-code", "claude-sonnet-5-5", 1_000_000],
  ["claude-code", "claude-opus-5-5", 1_000_000],
  ["codex", "gpt-6.2-sol", 500_000],
  ["codex", "gpt-6.2-astra", 272_000],
  ["copilot", "gpt-6-luna", 1_000_000],
  ["copilot", "claude-opus-5.5", 1_000_000],
  ["copilot", "claude-sonnet-5.5", 1_000_000],
].map(([tool, model, tokens]) => {
  const { source, checked } = NOTES[tool][0];
  return { tool, model, tokens, source, checked };
});
// shortcut: Copilot's stored calls do not identify helpers, include Copilot when imports preserve call provenance.
const byTool = Map.groupBy(WINDOWS.filter(row => row.tool !== "copilot"), row => row.tool);
const key = (tool, id) => tool + "\n" + id;

function sessionsWithContext(db, sessions, since, until) {
  const fills = new Map();
  let latest;
  for (const [tool, windows] of byTool) {
    const ids = new Set(sessions.filter(session => session.source === tool).map(session => session.id));
    if (!ids.size) continue;
    latest ??= db.prepare(`SELECT session, model, input FROM (
      SELECT session, model, input, row_number() OVER (PARTITION BY session ORDER BY at DESC, id DESC) AS rank
      FROM calls WHERE source = ? AND at >= ? AND at <= ? AND agent = 'main'
        AND granularity IS NOT 'session' AND session IN (SELECT value FROM json_each(?))
    ) WHERE rank = 1`);
    const calls = latest.all(tool, since, until, JSON.stringify([...ids]));
    for (const { session } of calls) ids.delete(session);
    // A recent subagent can put a session in the table even when its last main call predates the range.
    if (ids.size) calls.push(...latest.all(tool, "", since, JSON.stringify([...ids])));
    for (const call of calls) {
      const window = windows.find(row => row.model === call.model);
      // Claude sums fresh, reads and writes. Codex records input_tokens with the cache already included.
      // A zero can come from a Codex counter record with missing input.
      if (window && Number.isSafeInteger(call.input) && call.input > 0) {
        fills.set(key(tool, call.session), { share: call.input / window.tokens, model: call.model, tokens: window.tokens });
      }
    }
  }
  return sessions.map(row => ({ ...row, contextFill: fills.get(key(row.source, row.id)) ?? null }));
}

module.exports = { WINDOWS, sessionsWithContext };
