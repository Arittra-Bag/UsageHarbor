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
const { importCopilotChat } = require('./copilot-chat.cjs');
const { importPi } = require('./pi.cjs');
const { importOpenClaw } = require('./openclaw.cjs');
const { importDeepSeek } = require('./deepseek.cjs');
const { importKiloCli } = require('./kilo-cli.cjs');
const { importZed } = require('./zed.cjs');
const { importAntigravity } = require('./antigravity.cjs');
const { importGrok } = require('./grok.cjs');
const { importOpenClaude } = require('./openclaude.cjs');
const { importAmp } = require('./amp.cjs');
const { importKimi } = require('./kimi.cjs');
const { importMux } = require('./mux.cjs');
const { importForge } = require('./forge.cjs');
const { importCodebuff } = require('./codebuff.cjs');
const { importCommandCode } = require('./command-code.cjs');
const { importZCode } = require('./zcode.cjs');
const { importDevin } = require('./devin.cjs');
const { importAugment } = require('./augment.cjs');
const { importMimo } = require('./mimo.cjs');
const { importJcode } = require('./jcode.cjs');
const { importMuse } = require('./muse.cjs');
const { importIbmBob } = require('./ibm-bob.cjs');
const { importHermes } = require('./hermes.cjs');
const { importGoose } = require('./goose.cjs');
const { importCrush } = require('./crush.cjs');
const { importDroid } = require('./droid.cjs');
const { importMistralVibe } = require('./mistral-vibe.cjs');
const { importFx } = require('./fx.cjs');
const { SOURCES: LIST } = require('../sources.cjs');

const IMPORTERS = {
  'claude-code': importClaude, codex: importCodex, opencode: importOpenCode, gemini: importGemini, copilot: importCopilot,
  'copilot-chat': importCopilotChat, cline: importCline, qwen: importQwen, pi: importPi, openclaw: importOpenClaw,
  'deepseek-harness': importDeepSeek, 'kilo-cli': importKiloCli, zed: importZed, antigravity: importAntigravity,
  'grok-build': importGrok, openclaude: importOpenClaude, amp: importAmp, kimi: importKimi, mux: importMux, forge: importForge,
  codebuff: importCodebuff, 'command-code': importCommandCode, zcode: importZCode, 'devin-cli': importDevin,
  augment: importAugment, 'mimo-code': importMimo, jcode: importJcode, 'muse-code': importMuse, 'ibm-bob': importIbmBob,
  hermes: importHermes, goose: importGoose, crush: importCrush, droid: importDroid, 'mistral-vibe': importMistralVibe,
  fx: importFx,
};
const SOURCES = LIST.map(({ id, name }) => [IMPORTERS[id], id, name]);

// state: prior per-file states by key. commit({ rows, states, limits, drop }) stores rows and states together (drop
// names stored calls to remove first) and must
// resolve before reading goes on, so a saved offset never runs ahead of its rows.
// enabled: { [source id]: false } skips a source the person turned off.
// only: absolute file paths for a quick run, which reads just those files (each source still checks they are its own)
// instead of discovering folders. extraRoots: [{ source, path, label }] more folders per source, rows carry account: label.
// copied: { [real path]: [[start, end]] } byte ranges the switch card copied into a Codex rollout from another folder.
function createImporter({ home = os.homedir(), env = process.env, platform = process.platform, state = {}, enabled = {}, only, extraRoots = [], copied = {}, commit }) {
  async function runOnce(onProgress) {
    let commitError = null;
    const guarded = (batch) => Promise.resolve(commit(batch)).catch((error) => {
      commitError = error;
      throw error;
    });
    const quick = Array.isArray(only) ? only.filter((file) => typeof file === 'string' && file).map((file) => path.resolve(file)) : undefined;
    const options = { home, env, platform, state, commit: guarded, onProgress, only: quick, extra: Array.isArray(extraRoots) ? extraRoots : [], copied };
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
