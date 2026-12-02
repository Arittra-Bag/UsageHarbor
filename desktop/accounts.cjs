'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { exists } = require('./importers/jsonl.cjs');

// marks: what a sibling folder must hold to count as a home. The name alone is not enough. Only names are checked.
// inner: the variable names the folder that holds the data folder, as GEMINI_CLI_HOME stands in for the home folder and
// Gemini CLI keeps everything in <GEMINI_CLI_HOME>/.gemini (packages/core/src/utils/paths.ts homedir() and
// packages/core/src/config/storage.ts getGlobalGeminiDir(), at v0.72.0). So ~/.gemini-work holds .gemini.
const KINDS = [
  { kind: 'claude', name: '.claude', env: 'CLAUDE_CONFIG_DIR', marks: ['.claude.json', 'projects'] },
  { kind: 'codex', name: '.codex', env: 'CODEX_HOME', marks: ['config.toml', 'sessions'] },
  { kind: 'gemini', name: '.gemini', env: 'GEMINI_CLI_HOME', inner: true, marks: ['settings.json', 'tmp'] },
];

// A folder added by hand for an inner kind may be the variable's folder or the data folder inside it.
function dataDir(kind, dir) {
  const inner = KINDS.find((k) => k.kind === kind && k.inner);
  return inner && exists(path.join(dir, inner.name)) ? path.join(dir, inner.name) : dir;
}

// The only keys read from oauthAccount. The owner approved these and nothing else.
const FIELDS = {
  email: 'emailAddress',
  orgId: 'organizationUuid',
  orgName: 'organizationName',
  orgType: 'organizationType',
  seatTier: 'seatTier',
  role: 'organizationRole',
};

// Folders are never resolved through symlinks, because Claude Code ties the login to the path as typed.
function findHomes({ home, env = {} }) {
  let children = [];
  try { children = fs.readdirSync(home).sort(); } catch {}
  const homes = [];
  const seen = new Set();
  for (const { kind, name, env: variable, inner, marks } of KINDS) {
    const data = (dir) => (inner ? path.join(dir, name) : dir);
    const add = (dir, isDefault) => {
      const full = path.resolve(dir);
      if (seen.has(full) || !exists(full)) return;
      seen.add(full);
      const base = path.basename(inner ? path.dirname(full) : full);
      const label = isDefault ? 'default' : (base.startsWith(`${name}-`) && base.slice(name.length + 1)) || base;
      homes.push({ kind, dir: full, label, isDefault });
    };
    const named = (kind === 'claude' ? String(env[variable] || '').split(',') : [String(env[variable] || '')])
      .map((dir) => dir.trim()).filter(Boolean);
    // The importers read these folders as the default account. Codex and Gemini CLI then skip their folder in home,
    // so it is not listed as read.
    if (kind === 'claude' || !named.length) add(path.join(home, name), true);
    for (const dir of named) add(data(dir), true);
    for (const child of children) {
      // claude-swap keeps saved logins in its backup folder, so it is never treated as a home.
      if (!child.startsWith(`${name}-`) || child === '.claude-swap-backup') continue;
      const dir = data(path.join(home, child));
      if (marks.some((mark) => fs.existsSync(path.join(dir, mark)))) add(dir, false);
    }
  }
  return homes;
}

// The default folder keeps its settings file beside it in home. Every other folder keeps it inside.
function readClaudeAccount(dir, { home }) {
  const file = path.resolve(dir) === path.resolve(home, '.claude') ? path.join(home, '.claude.json') : path.join(dir, '.claude.json');
  let account;
  try { account = JSON.parse(fs.readFileSync(file, 'utf8')).oauthAccount; } catch { return null; }
  if (!account || typeof account !== 'object') return null;
  const fields = Object.fromEntries(Object.entries(FIELDS).map(([field, key]) => [field, typeof account[key] === 'string' ? account[key] : null]));
  // Anthropic names a personal organization after its email, as in "name@example.com's Organization". The email shows only
  // in Sources and settings, so such a name is kept as Personal.
  if (fields.orgName?.includes('@')) fields.orgName = 'Personal';
  return fields;
}

module.exports = { findHomes, dataDir, readClaudeAccount };
