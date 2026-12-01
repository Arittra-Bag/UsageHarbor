'use strict';

const os = require('node:os');
const { importClaude } = require('./claude.cjs');
const { importCodex } = require('./codex.cjs');
const { importOpenCode } = require('./opencode.cjs');

const SOURCES = [[importClaude, 'claude-code', 'Claude Code'], [importCodex, 'codex', 'Codex'], [importOpenCode, 'opencode', 'OpenCode']];

// state: prior per-file states by key. commit({ rows, states, limits }) stores rows and states together and must
// resolve before reading goes on, so a saved offset never runs ahead of its rows.
// enabled: { [source id]: false } skips a source the person turned off.
function createImporter({ home = os.homedir(), env = process.env, platform = process.platform, state = {}, enabled = {}, commit }) {
  async function runOnce(onProgress) {
    let commitError = null;
    const guarded = (batch) => Promise.resolve(commit(batch)).catch((error) => {
      commitError = error;
      throw error;
    });
    const options = { home, env, platform, state, commit: guarded, onProgress };
    const sources = [];
    for (const [run, id, name] of SOURCES) {
      if (enabled[id] === false) {
        sources.push({ id, name, found: false, disabled: true, roots: [], files: 0, rows: 0, bytes: 0, lastAt: null, error: null, skipped: 0 });
        continue;
      }
      try {
        sources.push(await run(options));
      } catch (error) {
        // A failed commit stops the run. Any other surprise only marks its source.
        if (commitError) throw commitError;
        sources.push({ id, name, found: false, roots: [], files: 0, rows: 0, bytes: 0, lastAt: null, error: String(error?.message || error), skipped: 0 });
      }
    }
    return { sources };
  }
  return { runOnce };
}

module.exports = { createImporter };
