'use strict';

const os = require('node:os');
const path = require('node:path');
const { importClaude } = require('./claude.cjs');
const { importCodex } = require('./codex.cjs');
const { importOpenCode } = require('./opencode.cjs');
const { importGemini } = require('./gemini.cjs');
const { importCopilot } = require('./copilot.cjs');
const { importCline } = require('./cline.cjs');
const { importQwen } = require('./qwen.cjs');

const SOURCES = [
  [importClaude, 'claude-code', 'Claude Code'], [importCodex, 'codex', 'Codex'], [importOpenCode, 'opencode', 'OpenCode'],
  [importGemini, 'gemini', 'Gemini CLI'], [importCopilot, 'copilot', 'Copilot CLI'], [importCline, 'cline', 'Cline, Roo Code, Kilo Code'],
  [importQwen, 'qwen', 'Qwen Code'],
];

// state: prior per-file states by key. commit({ rows, states, limits }) stores rows and states together and must
// resolve before reading goes on, so a saved offset never runs ahead of its rows.
// enabled: { [source id]: false } skips a source the person turned off.
// only: absolute file paths for a quick run, which reads just those files (each source still checks they are its own)
// instead of discovering folders. extraRoots: [{ source, path, label }] more folders per source, rows carry account: label.
function createImporter({ home = os.homedir(), env = process.env, platform = process.platform, state = {}, enabled = {}, only, extraRoots = [], commit }) {
  async function runOnce(onProgress) {
    let commitError = null;
    const guarded = (batch) => Promise.resolve(commit(batch)).catch((error) => {
      commitError = error;
      throw error;
    });
    const quick = Array.isArray(only) ? only.filter((file) => typeof file === 'string' && file).map((file) => path.resolve(file)) : undefined;
    const options = { home, env, platform, state, commit: guarded, onProgress, only: quick, extra: Array.isArray(extraRoots) ? extraRoots : [] };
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
