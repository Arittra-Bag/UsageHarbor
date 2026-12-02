'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findHomes, dataDir, readClaudeAccount } = require('../desktop/accounts.cjs');

const ALLOWED = ['email', 'orgId', 'orgName', 'orgType', 'role', 'seatTier'];

function settings(org) {
  return JSON.stringify({
    oauthAccount: {
      accountUuid: 'acct-1',
      emailAddress: 'person@example.test',
      organizationUuid: `org-${org}`,
      organizationName: `Team ${org}`,
      organizationType: 'claude_team',
      organizationRole: 'user',
      workspaceRole: 'workspace_admin',
      seatTier: 'team_standard',
      displayName: 'Fake Person',
      fullName: 'Fake Person Full',
      billingType: 'stripe_subscription',
      accessToken: 'FAKE-TOKEN-inside',
    },
    accessToken: 'FAKE-TOKEN-outside',
    cachedUsageUtilization: { accountUuid: 'acct-1', utilization: {} },
    projects: { '/tmp/x': { history: [] } },
  });
}

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor accounts '));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const put = (file, text = '') => {
    fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
    fs.writeFileSync(path.join(home, file), text);
  };
  const dir = (name) => fs.mkdirSync(path.join(home, name), { recursive: true });
  dir('.claude/projects');
  put('.claude.json', settings('A'));
  put('.claude-work/.claude.json', settings('B'));
  dir('.claude-red/projects');
  dir('.claude-empty');
  put('.claude-swap-backup/.claude.json', '{}');
  put('.claude-file');
  dir('elsewhere/claude-env');
  dir('nested/.claude-deep/projects');
  dir('.codex/sessions');
  dir('.codex-work/sessions');
  put('.codex-biz/config.toml');
  dir('.codex-empty');
  dir('elsewhere/codex-env');
  // Gemini CLI keeps its data in .gemini inside the folder GEMINI_CLI_HOME names, so a sibling holds .gemini too.
  dir('.gemini/tmp');
  dir('.gemini-work/.gemini/tmp');
  put('.gemini-alt/.gemini/settings.json', '{}');
  dir('.gemini-bare/tmp');
  dir('.gemini-empty/.gemini');
  dir('elsewhere/gemini-env/.gemini');
  return home;
}

test('findHomes lists default, named and sibling homes', (t) => {
  const home = tempHome(t);
  const env = {
    CLAUDE_CONFIG_DIR: ` ${path.join(home, 'elsewhere', 'claude-env')} , ${path.join(home, '.claude-work')},${path.join(home, 'missing')}`,
    CODEX_HOME: path.join(home, 'elsewhere', 'codex-env'),
    GEMINI_CLI_HOME: path.join(home, 'elsewhere', 'gemini-env'),
  };
  const homes = findHomes({ home, env, platform: process.platform });
  const at = (...parts) => path.join(home, ...parts);
  assert.deepEqual(homes, [
    // The importers read every folder these variables name as the default account, and Codex then skips ~/.codex.
    { kind: 'claude', dir: at('.claude'), label: 'default', isDefault: true },
    { kind: 'claude', dir: at('elsewhere', 'claude-env'), label: 'default', isDefault: true },
    { kind: 'claude', dir: at('.claude-work'), label: 'default', isDefault: true },
    { kind: 'claude', dir: at('.claude-red'), label: 'red', isDefault: false },
    { kind: 'codex', dir: at('elsewhere', 'codex-env'), label: 'default', isDefault: true },
    { kind: 'codex', dir: at('.codex-biz'), label: 'biz', isDefault: false },
    { kind: 'codex', dir: at('.codex-work'), label: 'work', isDefault: false },
    // A sibling counts only with a marked .gemini inside, and the folder found is that .gemini.
    { kind: 'gemini', dir: at('elsewhere', 'gemini-env', '.gemini'), label: 'default', isDefault: true },
    { kind: 'gemini', dir: at('.gemini-alt', '.gemini'), label: 'alt', isDefault: false },
    { kind: 'gemini', dir: at('.gemini-work', '.gemini'), label: 'work', isDefault: false },
  ]);
  // Without the variables the usual folders are the defaults and the rest are only offered.
  assert.deepEqual(findHomes({ home, env: {} }).filter((found) => found.isDefault).map((found) => found.dir), [at('.claude'), at('.codex'), at('.gemini')]);
  // A Gemini CLI folder added by hand may be the GEMINI_CLI_HOME folder or the .gemini inside it.
  assert.equal(dataDir('gemini', at('.gemini-work')), at('.gemini-work', '.gemini'));
  assert.equal(dataDir('gemini', at('.gemini-work', '.gemini')), at('.gemini-work', '.gemini'));
  assert.equal(dataDir('claude', at('.claude-work')), at('.claude-work'));
});

test('findHomes copes with an empty or missing home', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor accounts '));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.deepEqual(findHomes({ home, env: {} }), []);
  assert.deepEqual(findHomes({ home: path.join(home, 'gone'), env: {} }), []);
});

test('readClaudeAccount returns only the approved fields', (t) => {
  const home = tempHome(t);
  const expected = (org) => ({
    email: 'person@example.test',
    orgId: `org-${org}`,
    orgName: `Team ${org}`,
    orgType: 'claude_team',
    seatTier: 'team_standard',
    role: 'user',
  });
  const main = readClaudeAccount(path.join(home, '.claude'), { home });
  const work = readClaudeAccount(path.join(home, '.claude-work'), { home });
  assert.deepEqual(main, expected('A'));
  assert.deepEqual(work, expected('B'));
  assert.deepEqual(Object.keys(work).sort(), ALLOWED);
  assert.ok(!JSON.stringify([main, work]).includes('FAKE-TOKEN'));
});

test('readClaudeAccount returns null fields for missing or odd values', (t) => {
  const home = tempHome(t);
  fs.writeFileSync(path.join(home, '.claude-work', '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'acct-2', seatTier: null, organizationName: { accessToken: 'FAKE-TOKEN' } } }));
  assert.deepEqual(readClaudeAccount(path.join(home, '.claude-work'), { home }), {
    email: null, orgId: null, orgName: null, orgType: null, seatTier: null, role: null,
  });
});

test('readClaudeAccount keeps the email out of a personal organization name', (t) => {
  const home = tempHome(t);
  fs.writeFileSync(path.join(home, '.claude-work', '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'person@example.test',
    organizationUuid: 'org-P', organizationName: "person@example.test's Organization", organizationType: 'claude_max', organizationRole: 'admin' } }));
  const account = readClaudeAccount(path.join(home, '.claude-work'), { home });
  assert.equal(account.orgName, 'Personal');
  // The email is still read for Sources and settings, and nowhere else carries it.
  assert.equal(account.email, 'person@example.test');
  assert.ok(!JSON.stringify({ ...account, email: null }).includes('@'));
});

test('readClaudeAccount returns null without a usable settings file', (t) => {
  const home = tempHome(t);
  assert.equal(readClaudeAccount(path.join(home, '.claude-red'), { home }), null);
  for (const text of ['{ not json', 'null', '{}', '{"oauthAccount":"x"}']) {
    fs.writeFileSync(path.join(home, '.claude-work', '.claude.json'), text);
    assert.equal(readClaudeAccount(path.join(home, '.claude-work'), { home }), null);
  }
});
