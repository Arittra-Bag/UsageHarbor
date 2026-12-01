'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { exists } = require('./importers/jsonl.cjs');

// marks: what a sibling folder must hold to count as a home. The name alone is not enough.
const KINDS = [
  { kind: 'claude', name: '.claude', marks: ['.claude.json', 'projects'] },
  { kind: 'codex', name: '.codex', marks: ['config.toml', 'sessions'] },
];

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
  for (const { kind, name, marks } of KINDS) {
    const add = (dir, isDefault) => {
      const full = path.resolve(dir);
      if (seen.has(full) || !exists(full)) return;
      seen.add(full);
      const base = path.basename(full);
      const label = isDefault ? 'default' : (base.startsWith(`${name}-`) && base.slice(name.length + 1)) || base;
      homes.push({ kind, dir: full, label, isDefault });
    };
    const named = (kind === 'claude' ? String(env.CLAUDE_CONFIG_DIR || '').split(',') : [String(env.CODEX_HOME || '')])
      .map((dir) => dir.trim()).filter(Boolean);
    // The importers read these folders as the default account. Codex then skips ~/.codex, so it is not listed as read.
    if (kind === 'claude' || !named.length) add(path.join(home, name), true);
    for (const dir of named) add(dir, true);
    for (const child of children) {
      // claude-swap keeps saved logins in its backup folder, so it is never treated as a home.
      if (!child.startsWith(`${name}-`) || child === '.claude-swap-backup') continue;
      const dir = path.join(home, child);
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
  return Object.fromEntries(Object.entries(FIELDS).map(([field, key]) => [field, typeof account[key] === 'string' ? account[key] : null]));
}

module.exports = { findHomes, readClaudeAccount };
