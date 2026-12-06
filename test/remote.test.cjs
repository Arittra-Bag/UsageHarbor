'use strict';

// Remote servers over SSH: the host check, the ssh arguments, what may be copied, the archive and remove guards, and a
// whole sync and import against a stand-in ssh. No test ever starts the real ssh.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { execFileSync } = require('node:child_process');
const remote = require('../desktop/remote.cjs');
const { SOURCES } = require('../desktop/sources.cjs');
const { createImporter } = require('../desktop/importers/index.cjs');

const posix = process.platform !== 'win32';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uh-remote-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

// Every file under dir as a sorted list of forward slash paths.
function tree(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')).sort();
}

test('a host is an ssh alias or user@host and nothing else', () => {
  for (const good of ['myserver', 'build-box_2', 'me@10.0.0.5', 'dev@gpu.example.com', 'fe80::1', '::1', 'A.b-c']) assert.equal(remote.checkHost(good), good);
  const bad = ['', ' ', 'my server', '-oProxyCommand=x', 'me@-oProxyCommand=x', 'a;b', '$(id)', '`id`', 'a|b', 'a&b', "a'b", 'a"b', 'a\nb', 'a/b', 'a\\b',
    'a@b@c', '@', 'me@', 'a b@c', 'host>x', 'a*', 'a=b', 'a'.repeat(254), null, undefined, 42, ['myserver'], 'me@box:2222', 'box:22'];
  for (const value of bad) assert.throws(() => remote.checkHost(value), /server|Type the|port/i, String(value));
  // A port typed after the host would otherwise reach ssh as part of the name.
  for (const value of ['me@box:2222', 'box:22']) assert.throws(() => remote.checkHost(value), /A port needs a Host entry with Port/, value);
  assert.equal(remote.checkHost('a'.repeat(253)).length, 253);
});

test('ssh never prompts, gets an argument array and has -- before the host', () => {
  const args = remote.sshArgs('me@myserver');
  assert.deepEqual(args.slice(0, -1), ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
    '-o', 'ClearAllForwardings=yes', '--', 'me@myserver']);
  assert.equal(args.at(-1), remote.remoteCommand());
  assert.throws(() => remote.sshArgs('-oProxyCommand=x'));
  assert.throws(() => remote.sshArgs('a;b'));
});

test('the command for the server names only allowlisted folders and log files', () => {
  const command = remote.remoteCommand();
  assert.match(command, /^sh -c 'find [^']+ \| tar -cf - --null -T -'$/);
  for (const entry of remote.ALLOW) assert.ok(command.includes(` ${entry.dir} `), entry.dir);
  for (const dir of ['.claude/projects', '.codex/sessions', '.codex/archived_sessions', '.gemini/tmp']) assert.ok(command.includes(dir), dir);
  assert.ok(command.includes('-type f'));
  assert.ok(!command.includes('-mmin'));
  // Only the sync age is ever added, and only as a whole number.
  assert.ok(remote.remoteCommand(7).includes(' -mmin -7 '));
  for (const odd of [0, -3, 1.5, '5; rm -rf ~', NaN, null]) assert.equal(remote.remoteCommand(odd), command, String(odd));
});

test('the allowlist is plain relative folders of tools that take extra folders', () => {
  const folders = new Set(SOURCES.filter((source) => source.folders).map((source) => source.id));
  for (const entry of remote.ALLOW) {
    assert.match(entry.dir, /^\.[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)+$/, entry.dir);
    assert.ok(!entry.dir.split('/').includes('..'));
    assert.ok(folders.has(entry.source), entry.source);
    assert.ok(entry.root === '' || entry.dir.startsWith(entry.root + '/'), entry.dir);
    for (const suffix of entry.suffixes) assert.match(suffix, /^\.[a-z.]+$/);
  }
});

test('login files, keys and tokens are never in the transfer list', () => {
  const secrets = ['.credentials.json', 'auth.json', 'oauth_creds.json', 'google_accounts.json', 'secrets.json', 'session.json', '.claude.json', '.env',
    '.env.local', 'access_token.json', 'refresh-tokens.jsonl', 'OAuth.json', 'client_secret.json', 'credentials.json', 'login.keychain.json',
    'server.pem.json', 'id_rsa.json', 'id_ed25519.jsonl', 'api.key.json', '._session.jsonl'];
  const command = remote.remoteCommand();
  for (const entry of remote.ALLOW) {
    for (const name of secrets) {
      assert.ok(remote.denied(name), name);
      assert.equal(remote.allowed(`${entry.dir}/${name}`), null, `${entry.dir}/${name}`);
      assert.equal(remote.allowed(`${entry.dir}/deep/er/${name}`), null);
    }
  }
  // The server is told to leave them out as well, so they are never even sent.
  for (const name of remote.DENY_NAMES) assert.ok(command.includes(`! -iname ${name} `), name);
  for (const part of remote.DENY_PARTS) assert.ok(command.includes(`! -iname \\*${part}\\*`), part);
  // Login files sit beside the log folders, and those folders are not asked for.
  for (const beside of ['.claude/.credentials.json', '.claude.json', '.codex/auth.json', '.codex/config.toml', '.gemini/oauth_creds.json',
    '.gemini/settings.json', '.ssh/id_ed25519', '.ssh/config', '.env', '.aws/credentials', '.netrc', '.bash_history', '.augment/session.json',
    '.local/share/amp/secrets.json']) {
    assert.equal(remote.allowed(beside), null, beside);
  }
  for (const entry of remote.ALLOW) assert.ok(!/ssh|aws|gnupg|keychain/i.test(entry.dir));
});

test('an archive path is saved only when it is a log inside an allowlisted folder', () => {
  assert.equal(remote.allowed('.claude/projects/p/s.jsonl'), '.claude/projects/p/s.jsonl');
  assert.equal(remote.allowed('./.codex/sessions/2026/12/01/rollout-1.jsonl'), '.codex/sessions/2026/12/01/rollout-1.jsonl');
  assert.equal(remote.allowed('.gemini/tmp/abc/chats/session-1.json'), '.gemini/tmp/abc/chats/session-1.json');
  for (const name of ['/etc/passwd', '/home/me/.claude/projects/p/s.jsonl', '../.claude/projects/p/s.jsonl', '.claude/projects/../../.ssh/s.jsonl',
    '.claude/projects/p/../../../x.jsonl', '.claude/projects//s.jsonl', '.claude/projects/./s.jsonl', '.claude\\projects\\s.jsonl',
    '.claude/projects/..\\..\\s.jsonl', 'C:/Users/me/s.jsonl', '.claude/projects/p/s.jsonl:stream', '.claude/projects/p/s.jsonl\0.txt',
    '.claude/projects/p/run.sh', '.claude/projects', '.claude/projectsx/s.jsonl', '.claude/settings.json', 'notes.jsonl', '', null, 7]) {
    assert.equal(remote.allowed(name), null, String(name));
  }
});

// One tar entry: a 512 byte header and the padded data.
function entry(name, data = '', type = '0', link = '') {
  const body = Buffer.from(data);
  const head = Buffer.alloc(512);
  head.write(name, 0, 100);
  head.write('0000644\0', 100);
  head.write('0000000\0', 108);
  head.write('0000000\0', 116);
  head.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
  head.write('00000000000\0', 136);
  head.write('        ', 148);
  head.write(type, 156);
  head.write(link, 157, 100);
  head.write('ustar\0' + '00', 257, 'latin1');
  let sum = 0;
  for (const byte of head) sum += byte;
  head.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return Buffer.concat([head, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}
const END = Buffer.alloc(1024);
// The archive in uneven pieces, as a pipe delivers it.
function pieces(buffer, size = 333) {
  const out = [];
  for (let at = 0; at < buffer.length; at += size) out.push(buffer.subarray(at, at + size));
  return Readable.from(out);
}

test('a hostile archive cannot write outside the mirror or plant a login file', async (t) => {
  const base = tmp(t);
  const dir = path.join(base, 'remote', 'box');
  const long = `.claude/projects/${'d'.repeat(120)}/long.jsonl`;
  const pax = (record) => `${record.length + String(record.length + 3).length + 2} ${record}\n`;
  const archive = Buffer.concat([
    entry('.claude/projects/a/ok.jsonl', 'good\n'),
    entry('../evil.jsonl', 'bad'),
    entry('/tmp/uh-evil/.claude/projects/abs.jsonl', 'bad'),
    entry('.claude/projects/../../../evil2.jsonl', 'bad'),
    entry('.claude/projects/a/link.jsonl', '', '2', '/etc/passwd'),
    entry('.claude/projects/a/hard.jsonl', '', '1', '.claude/.credentials.json'),
    entry('.claude/projects/escape', '', '2', '../../..'),
    entry('.claude/projects/escape/through.jsonl', 'bad'),
    entry('.claude/projects/a/', '', '5'),
    entry('.claude/.credentials.json', 'SECRET'),
    entry('.claude/projects/a/auth.json', 'SECRET'),
    entry('.codex/auth.json', 'SECRET'),
    entry('.codex/sessions/.env', 'SECRET'),
    entry('././@LongLink', long + '\0', 'L'),
    entry('.claude/projects/short', 'long name\n'),
    entry('PaxHeader/x', pax('path=../../pax-evil.jsonl'), 'x'),
    entry('.claude/projects/a/renamed.jsonl', 'bad'),
    entry('PaxHeader/y', pax('path=.codex/sessions/pax.jsonl'), 'x'),
    entry('whatever', 'pax name\n'),
    END,
  ]);
  const result = await remote.extract(pieces(archive), dir);
  // The entry after the link named "escape" lands in a plain folder of that name, inside the mirror.
  assert.deepEqual(tree(base), ['remote/box/.claude/projects/a/ok.jsonl', `remote/box/${long}`, 'remote/box/.claude/projects/escape/through.jsonl',
    'remote/box/.codex/sessions/pax.jsonl']);
  assert.equal(result.files, 4);
  assert.equal(fs.readFileSync(path.join(dir, '.codex', 'sessions', 'pax.jsonl'), 'utf8'), 'pax name\n');
  // No link from the archive was created.
  assert.ok(fs.lstatSync(path.join(dir, '.claude', 'projects', 'escape')).isDirectory());
  assert.throws(() => fs.lstatSync(path.join(dir, '.claude', 'projects', 'a', 'link.jsonl')));
});

test('a file is rewritten in place and cut to its new size', async (t) => {
  const dir = tmp(t);
  const file = path.join(dir, '.claude', 'projects', 'a', 's.jsonl');
  await remote.extract(pieces(Buffer.concat([entry('.claude/projects/a/s.jsonl', 'one\ntwo\nthree\n'), END])), dir);
  const inode = fs.statSync(file).ino;
  await remote.extract(pieces(Buffer.concat([entry('.claude/projects/a/s.jsonl', 'one\ntwo\nthree\nfour\n'), END])), dir);
  assert.equal(fs.readFileSync(file, 'utf8'), 'one\ntwo\nthree\nfour\n');
  assert.equal(fs.statSync(file).ino, inode);
  await remote.extract(pieces(Buffer.concat([entry('.claude/projects/a/s.jsonl', 'new\n'), END])), dir);
  assert.equal(fs.readFileSync(file, 'utf8'), 'new\n');
});

test('output that is not an archive is refused and an empty one is fine', async (t) => {
  const dir = tmp(t);
  await assert.rejects(remote.extract(pieces(Buffer.from('Welcome to the server!\n'.repeat(40))), dir), /not a file archive/);
  await assert.rejects(remote.extract(pieces(entry('.claude/projects/a/cut.jsonl', 'x'.repeat(2000)).subarray(0, 900)), dir), /not a file archive/);
  assert.deepEqual(await remote.extract(pieces(Buffer.alloc(0)), dir), { files: 0, bytes: 0, skipped: 0, ended: false });
  assert.deepEqual(await remote.extract(pieces(Buffer.alloc(10240)), dir), { files: 0, bytes: 0, skipped: 0, ended: true });
});

test('a link already inside the mirror never carries a write out of it', { skip: !posix }, async (t) => {
  const base = tmp(t);
  const dir = path.join(base, 'mirror');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(dir);
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(dir, '.claude'));
  await assert.rejects(remote.extract(pieces(Buffer.concat([entry('.claude/projects/a/s.jsonl', 'x'), END])), dir), /link that leads outside/);
  assert.deepEqual(tree(outside), []);
  // A link in place of the file itself is not followed.
  fs.mkdirSync(path.join(dir, '.codex', 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'target.txt'), 'keep');
  fs.symlinkSync(path.join(outside, 'target.txt'), path.join(dir, '.codex', 'sessions', 's.jsonl'));
  await assert.rejects(remote.extract(pieces(Buffer.concat([entry('.codex/sessions/s.jsonl', 'overwritten'), END])), dir));
  assert.equal(fs.readFileSync(path.join(outside, 'target.txt'), 'utf8'), 'keep');
});

test('remove deletes only a folder directly inside the remote folder', { skip: !posix }, (t) => {
  const base = tmp(t);
  const remoteDir = path.join(base, 'remote');
  write(path.join(remoteDir, 'box-1234', '.claude', 'projects', 's.jsonl'), 'x');
  write(path.join(remoteDir, 'other-5678', 'keep.txt'), 'x');
  write(path.join(base, 'settings.json'), '{}');
  write(path.join(base, 'elsewhere', 'keep.txt'), 'x');
  for (const id of ['..', '.', '', '../elsewhere', 'box-1234/..', 'box-1234/.claude', '/etc', path.join(base, 'elsewhere'), 'a\\b', null, undefined, 5]) {
    assert.throws(() => remote.removeMirror(remoteDir, id), /Unknown server/, String(id));
  }
  // A link in the remote folder is taken away itself and its target stays.
  fs.symlinkSync(path.join(base, 'elsewhere'), path.join(remoteDir, 'linked-0000'));
  remote.removeMirror(remoteDir, 'linked-0000');
  remote.removeMirror(remoteDir, 'box-1234');
  remote.removeMirror(remoteDir, 'never-there');
  assert.deepEqual(tree(base), ['elsewhere/keep.txt', 'remote/other-5678/keep.txt', 'settings.json']);
});

test('a mirror folder name is safe and differs for hosts that look alike', () => {
  for (const host of ['myserver', 'me@host', 'fe80::1', '..', 'CON', 'a'.repeat(253)]) {
    const id = remote.hostId(host);
    assert.match(id, /^[A-Za-z0-9._-]{1,69}$/);
    assert.ok(id !== '.' && id !== '..');
  }
  assert.notEqual(remote.hostId('me@host'), remote.hostId('me_host'));
  assert.notEqual(remote.hostId('Box'), remote.hostId('box'));
  assert.equal(remote.labelOf({ id: 'x-1', host: 'me@host' }), 'me@host');
  assert.equal(remote.labelOf({ id: 'x-1', host: 'a'.repeat(200) }), 'x-1');
});

test('ssh failures are told in plain words', () => {
  assert.match(remote.explain('Host key verification failed.\r\n', 255), /Connect once in a terminal first/);
  // A changed key is a warning, never the advice to connect and accept it.
  assert.match(remote.explain('@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed.', 255), /host key changed/);
  assert.match(remote.explain('ssh: connect to host box port 22: No route to host', 255), /could not be reached/);
  assert.match(remote.explain('me@box: Permission denied (publickey,password).', 255), /refused the login.*never asks for a password.*IdentityAgent/);
  assert.match(remote.explain('ssh: connect to host box port 22: Operation timed out', 255), /did not answer in time/);
  assert.match(remote.explain('ssh: connect to host box port 22: Connection timed out', 255), /did not answer in time/);
  assert.match(remote.explain('ssh: Could not resolve hostname box: nodename nor servname provided', 255), /No server with that name/);
  assert.match(remote.explain('ssh: connect to host box port 22: Connection refused', 255), /refused the connection/);
  assert.equal(remote.explain('sh: tar: command not found\n', 127), 'The sync failed: sh: tar: command not found');
  assert.equal(remote.explain('', 3), 'The sync failed (ssh ended with code 3).');
  // ssh's warnings about the key name its path, so they never become the error text.
  const keyWarnings = ['Load key "/Users/me/.ssh/secret-key": bad permissions',
    'Warning: Identity file /Users/me/.ssh/secret-key not accessible: No such file or directory.',
    "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n@         WARNING: UNPROTECTED PRIVATE KEY FILE!          @\nPermissions 0644 for '/Users/me/.ssh/secret-key' are too open.\nIt is required that your private key files are NOT accessible by others.\nThis private key will be ignored.\nLoad key \"/Users/me/.ssh/secret-key\": bad permissions"];
  for (const said of keyWarnings) {
    assert.match(remote.explain(said, 1), /refused the login/, said);
    assert.equal(remote.steps(remote.explain(said, 255), { host: 'box' })[0].command, 'ssh box true');
    assert.equal(remote.explain(`${said}\nsh: tar: command not found`, 127), 'The sync failed: sh: tar: command not found');
  }
});

test('a chosen key file goes to ssh as its own argument with IdentitiesOnly, and a bad path is refused', (t) => {
  const key = path.join(tmp(t), 'id_test key');
  fs.writeFileSync(key, 'not a real key');
  const args = remote.sshArgs('me@myserver', null, key);
  assert.deepEqual(args.slice(0, -1), ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
    '-o', 'ClearAllForwardings=yes', '-i', key, '-o', 'IdentitiesOnly=yes', '--', 'me@myserver']);
  // Without a key the arguments are the ones from before keys.
  for (const none of [undefined, null, '']) assert.deepEqual(remote.sshArgs('me@myserver', null, none), remote.sshArgs('me@myserver'));
  for (const bad of ['-oProxyCommand=x', 'relative/key', path.join(path.dirname(key), 'missing'), path.dirname(key), `${key}\0x`, 42, {}, ['x']]) {
    assert.throws(() => remote.checkKey(bad), /Choose the key file again/, String(bad));
    assert.throws(() => remote.sshArgs('box', null, bad), /Choose the key file again/);
  }
  // The message never names the path.
  assert.throws(() => remote.checkKey('/no/such/secret-key'), (error) => !error.message.includes('secret-key'));
});

test('a network key path is refused before stat can reach out over SMB', (t) => {
  // Windows reads these as absolute, so only the explicit check stops them.
  assert.equal(path.win32.isAbsolute('\\\\host\\share\\k'), true);
  const stat = t.mock.method(fs, 'statSync');
  for (const unc of ['\\\\host\\share\\k', '//host/share/k', '\\\\?\\UNC\\host\\share\\k']) {
    assert.throws(() => remote.checkKey(unc), /Choose the key file again/, unc);
  }
  // On Windows a key must sit on a drive, so \??\UNC and root relative paths are refused too.
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.after(() => Object.defineProperty(process, 'platform', platform));
  for (const nt of ['\\??\\UNC\\host\\share\\k', '/Users/me/.ssh/id_test']) assert.throws(() => remote.checkKey(nt), /Choose the key file again/, nt);
  assert.equal(stat.mock.callCount(), 0);
});

test('each failure gives its own numbered steps, built from the host and key only', () => {
  const key = '/Users/me/.ssh/work key';
  const login = remote.explain('me@box: Permission denied (publickey).', 255);
  assert.deepEqual(remote.steps(login, { host: 'me@box', key, platform: 'darwin' }).map((step) => step.command ?? null),
    ["ssh -i '/Users/me/.ssh/work key' me@box true", "ssh-add --apple-use-keychain '/Users/me/.ssh/work key'", null]);
  assert.deepEqual(remote.steps(login, { host: 'box', platform: 'linux' }).map((step) => step.command ?? null), ['ssh box true', 'ssh-add', null]);
  // cmd and PowerShell take a Windows path bare, or in double quotes when it has a space. POSIX single quotes are wrong there.
  assert.deepEqual(remote.steps(login, { host: 'box', key: 'C:\\Users\\RUNNER~1\\keys\\id_test', platform: 'win32' }).map((step) => step.command ?? null),
    ['ssh -i C:\\Users\\RUNNER~1\\keys\\id_test box true', 'ssh-add C:\\Users\\RUNNER~1\\keys\\id_test', null]);
  assert.deepEqual(remote.steps(login, { host: 'box', key: 'C:\\Users\\Me Two\\.ssh\\id_test', platform: 'win32' }).map((step) => step.command ?? null),
    ['ssh -i "C:\\Users\\Me Two\\.ssh\\id_test" box true', 'ssh-add "C:\\Users\\Me Two\\.ssh\\id_test"', null]);
  assert.match(remote.steps(login, { host: 'box' }).at(-1).text, /Choose that key file here and press Test connection again/);
  assert.match(remote.steps(login, { host: 'box', row: true }).at(-1).text, /Remove this server/);
  const newKey = remote.steps(remote.explain('Host key verification failed.', 255), { host: 'box', key });
  assert.deepEqual([newKey[0].command, newKey[1].text], ['ssh box', 'Press Test connection again.']);
  assert.match(newKey[0].text, /fingerprint.*answer yes/);
  const changed = remote.steps(remote.explain('REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed.', 255), { host: 'box' });
  assert.ok(changed.every((step) => !step.command), 'a changed key is never fixed by a command');
  for (const said of ['Operation timed out', 'Could not resolve hostname box', 'Connection refused', 'No route to host']) {
    assert.match(remote.steps(remote.explain(`ssh: ${said}`, 255), { host: 'box' })[0].text, /address, your network and your VPN/, said);
  }
  assert.match(remote.steps('ssh was not found on this computer. Install OpenSSH, then sync again.', { host: 'box', platform: 'win32' })[0].text, /Optional features/);
  assert.match(remote.steps(remote.explain("tar: unrecognized option '--null'", 1), { host: 'box' })[1].text, /GNU tar and findutils/);
  assert.match(remote.steps(remote.explain('sh: find: not found', 127), { host: 'box' })[0].text, /BusyBox/);
  let port;
  try { remote.checkHost('127.0.0.1:1'); } catch (error) { port = error.message; }
  assert.deepEqual(remote.steps(port, { host: '127.0.0.1:1' }).map((step) => step.text),
    ['ssh takes the port separately.', 'Add a Host entry with HostName and Port to your ssh config.', 'Type that Host name here.']);
  // Anything else, and a message from before this release, gets no steps.
  for (const other of ['The sync failed (ssh ended with code 3).', 'The server did not answer.', 'Nothing was found on the server.']) {
    assert.equal(remote.steps(other, { host: 'box' }), null);
  }
});

// A stand-in for ssh: it runs the command meant for the server in a made up home folder on this computer.
function fakeSsh(dir) {
  const file = path.join(dir, 'ssh');
  fs.writeFileSync(file, `#!/bin/sh
printf '%s\\n' "$@" > "$FAKE_SSH_ARGS"
if [ -n "$FAKE_SSH_FAIL" ]; then echo "$FAKE_SSH_FAIL" >&2; exit 255; fi
for last; do :; done
cd "$FAKE_REMOTE_HOME" || exit 255
HOME="$FAKE_REMOTE_HOME" exec sh -c "$last"
`, { mode: 0o755 });
  return file;
}

function remoteHome(home, now) {
  const at = new Date(now - 60000).toISOString();
  const call = (id) => JSON.stringify({ type: 'assistant', timestamp: at, sessionId: 'remote-session', cwd: '/srv/remote-project', gitBranch: 'main',
    message: { id, model: 'claude-sonnet-5', role: 'assistant', content: [], usage: { input_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 500 } } }) + '\n';
  write(path.join(home, '.claude', 'projects', '-srv-remote-project', 'session.jsonl'), call('msg_remote_1') + call('msg_remote_2'));
  write(path.join(home, '.codex', 'sessions', '2026', '12', '01', 'rollout-remote.jsonl'), [
    { timestamp: at, type: 'session_meta', payload: { id: 'remote-codex', cwd: '/srv/remote-project', model_provider: 'openai', originator: 'codex_cli_rs' } },
    { timestamp: at, type: 'turn_context', payload: { model: 'gpt-6.1-sol', cwd: '/srv/remote-project' } },
    { timestamp: at, type: 'token_usage_record', payload: { session_id: 'remote-codex', response_id: 'resp_remote_1',
      usage: { input_tokens: 2000, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 80, reasoning_output_tokens: 0, total_tokens: 2080 } } },
  ].map((line) => JSON.stringify(line) + '\n').join(''));
  write(path.join(home, '.gemini', 'tmp', 'abc', 'chats', 'session-1.json'), '{"messages":[]}');
  // Everything below must stay on the server.
  for (const secret of ['.claude/.credentials.json', '.claude.json', '.claude/projects/.credentials.json', '.claude/projects/-srv-remote-project/auth.json',
    '.claude/projects/-srv-remote-project/api_token.jsonl', '.codex/auth.json', '.codex/config.toml', '.codex/sessions/.env', '.codex/sessions/oauth.jsonl',
    '.gemini/oauth_creds.json', '.gemini/google_accounts.json', '.gemini/tmp/abc/oauth_creds.json', '.gemini/tmp/secrets.json', '.ssh/id_ed25519', '.env',
    '.claude/projects/-srv-remote-project/notes.txt']) {
    write(path.join(home, ...secret.split('/')), 'FAKE-SECRET');
  }
  fs.symlinkSync(path.join(home, '.codex', 'auth.json'), path.join(home, '.claude', 'projects', '-srv-remote-project', 'linked.jsonl'));
  fs.symlinkSync(path.join(home, '.ssh'), path.join(home, '.codex', 'sessions', 'keys'));
}

const COPIED = ['.claude/projects/-srv-remote-project/session.jsonl', '.codex/sessions/2026/12/01/rollout-remote.jsonl', '.gemini/tmp/abc/chats/session-1.json'];

test('a sync through a stand-in ssh copies only logs, and the import labels them with the host', { skip: !posix }, async (t) => {
  const base = tmp(t);
  const now = Date.now();
  const home = path.join(base, 'server-home');
  remoteHome(home, now);
  const ssh = fakeSsh(base);
  process.env.FAKE_REMOTE_HOME = home;
  process.env.FAKE_SSH_ARGS = path.join(base, 'args.txt');
  delete process.env.FAKE_SSH_FAIL;
  t.after(() => { delete process.env.FAKE_REMOTE_HOME; delete process.env.FAKE_SSH_ARGS; delete process.env.FAKE_SSH_FAIL; });

  const remoteDir = path.join(base, 'profile', 'remote');
  const server = { id: remote.hostId('me@gpu-box'), host: 'me@gpu-box' };
  const dir = path.join(remoteDir, server.id);
  const first = await remote.sync({ host: server.host, dir, ssh });
  assert.equal(first.files, 3);
  assert.deepEqual(tree(dir), COPIED);
  for (const file of tree(dir)) assert.ok(!fs.readFileSync(path.join(dir, file), 'utf8').includes('FAKE-SECRET'), file);
  // What ssh was started with: the options, then --, the host and one command.
  assert.deepEqual(fs.readFileSync(process.env.FAKE_SSH_ARGS, 'utf8').trimEnd().split('\n'), remote.sshArgs(server.host));

  const roots = remote.extraRoots(remoteDir, [server]);
  assert.deepEqual(roots.map((root) => [root.source, path.relative(dir, root.path), root.label]).sort(),
    [['claude-code', '.claude', 'me@gpu-box'], ['codex', '.codex', 'me@gpu-box'], ['gemini', '.gemini', 'me@gpu-box']]);
  const rows = [];
  const local = path.join(base, 'local-home');
  fs.mkdirSync(local);
  const { sources } = await createImporter({ home: local, env: {}, platform: process.platform, extraRoots: roots,
    commit: ({ rows: batch = [] }) => { rows.push(...batch); } }).runOnce();
  assert.deepEqual(rows.map((row) => [row.source, row.account, row.extId]).sort(),
    [['claude-code', 'me@gpu-box', 'msg_remote_1'], ['claude-code', 'me@gpu-box', 'msg_remote_2'], ['codex', 'me@gpu-box', 'resp_remote_1']]);
  // No importer read anything but the three mirrored folders.
  for (const source of sources) for (const root of source.roots ?? []) assert.ok(root.startsWith(dir + path.sep), `${source.id}: ${root}`);

  // Nothing changed on the server: a later sync asks only for recent files and copies none.
  const old = new Date(now - 3600000);
  for (const file of COPIED) fs.utimesSync(path.join(home, ...file.split('/')), old, old);
  const quiet = await remote.sync({ host: server.host, dir, ssh, since: Date.now() - 60000 });
  assert.equal(quiet.files, 0);
  assert.match(fs.readFileSync(process.env.FAKE_SSH_ARGS, 'utf8'), / -mmin -3 /);
  // One log grew: only that one comes over, and the mirror's copy grows in place.
  fs.appendFileSync(path.join(home, ...COPIED[0].split('/')), '{"type":"summary"}\n');
  const grown = await remote.sync({ host: server.host, dir, ssh, since: Date.now() - 60000 });
  assert.equal(grown.files, 1);
  assert.equal(fs.readFileSync(path.join(dir, ...COPIED[0].split('/')), 'utf8'), fs.readFileSync(path.join(home, ...COPIED[0].split('/')), 'utf8'));
  assert.deepEqual(tree(dir), COPIED);

  // A server with none of the tools leaves no mirror folders, which the app reports as nothing found.
  const empty = path.join(base, 'empty-home');
  fs.mkdirSync(empty);
  process.env.FAKE_REMOTE_HOME = empty;
  const other = { id: remote.hostId('bare'), host: 'bare' };
  assert.equal((await remote.sync({ host: other.host, dir: path.join(remoteDir, other.id), ssh })).files, 0);
  assert.deepEqual(remote.extraRoots(remoteDir, [other]), []);

  process.env.FAKE_SSH_FAIL = 'Host key verification failed.';
  await assert.rejects(remote.sync({ host: server.host, dir, ssh }), /Connect once in a terminal first/);
  process.env.FAKE_SSH_FAIL = 'me@gpu-box: Permission denied (publickey).';
  await assert.rejects(remote.sync({ host: server.host, dir, ssh }), /refused the login/);
  await assert.rejects(remote.sync({ host: server.host, dir, ssh: path.join(base, 'no-such-ssh') }), /ssh was not found/);
  await assert.rejects(async () => remote.sync({ host: '-box', dir, ssh }), /dash/);
});

test('the connection test logs in with the sync\'s options and the key, runs a harmless check, and says why it failed', { skip: !posix }, async (t) => {
  const base = tmp(t);
  const home = path.join(base, 'server-home');
  fs.mkdirSync(home);
  const key = path.join(base, 'id_test');
  fs.writeFileSync(key, 'not a real key');
  const ssh = fakeSsh(base);
  process.env.FAKE_REMOTE_HOME = home;
  process.env.FAKE_SSH_ARGS = path.join(base, 'args.txt');
  delete process.env.FAKE_SSH_FAIL;
  t.after(() => { delete process.env.FAKE_REMOTE_HOME; delete process.env.FAKE_SSH_ARGS; delete process.env.FAKE_SSH_FAIL; });

  await remote.probe({ host: 'me@box', key, ssh });
  assert.deepEqual(fs.readFileSync(process.env.FAKE_SSH_ARGS, 'utf8').trimEnd().split('\n'), [...remote.sshArgs('me@box', null, key).slice(0, -1), remote.PROBE]);
  // The check writes nothing on the server.
  assert.deepEqual(fs.readdirSync(home), []);
  await remote.probe({ host: 'me@box', ssh });
  assert.ok(!fs.readFileSync(process.env.FAKE_SSH_ARGS, 'utf8').includes('IdentitiesOnly'));

  process.env.FAKE_SSH_FAIL = 'me@box: Permission denied (publickey).';
  await assert.rejects(remote.probe({ host: 'me@box', key, ssh }), /refused the login/);
  delete process.env.FAKE_SSH_FAIL;
  const tools = await remote.probe({ host: 'box', ssh: standIn(base, "echo \"tar: unrecognized option '--null'\" >&2\nexit 1") }).catch((error) => error.message);
  assert.match(tools, /^The test failed: tar: unrecognized option/);
  assert.match(remote.steps(tools, { host: 'box' })[1].text, /GNU tar and findutils/);
  // A host key not trusted yet, from Test connection, also says to test again, with the same steps a sync gets.
  process.env.FAKE_SSH_FAIL = 'Host key verification failed.';
  const newKey = await remote.probe({ host: 'box', ssh }).catch((error) => error.message);
  delete process.env.FAKE_SSH_FAIL;
  assert.match(newKey, /Connect once in a terminal first, then press Test connection again\.$/);
  assert.deepEqual(remote.steps(newKey, { host: 'box' }).map((step) => step.command ?? step.text), ['ssh box', 'Press Test connection again.']);
  assert.match(remote.explain('Host key verification failed.', 255), /then sync again\.$/);
  // From Test connection it says to test again, and its steps are the ones a sync gets.
  const noSsh = await remote.probe({ host: 'box', ssh: path.join(base, 'no-such-ssh') }).catch((error) => error.message);
  assert.match(noSsh, /^ssh was not found on this computer\. Install OpenSSH, then press Test connection again\.$/);
  assert.match(remote.steps(noSsh, { host: 'box', platform: 'win32' })[0].text, /Optional features/);
  await assert.rejects(remote.probe({ host: 'box', ssh: standIn(base, 'exec sleep 3'), limit: 300 }), /did not answer in time/);
  await assert.rejects(async () => remote.probe({ host: 'box', key: 'relative', ssh }), /Choose the key file again/);
});

// A stand-in ssh that runs body, a short sh script, in place of the server.
function standIn(dir, body) {
  const file = path.join(dir, 'ssh-stand-in');
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

test('a Droid session from a server keeps the server\'s file time and its transcript', { skip: !posix }, async (t) => {
  const base = tmp(t);
  const home = path.join(base, 'server-home');
  const settings = path.join(home, '.factory', 'sessions', '-srv-droid-project', 'drd-1.settings.json');
  write(settings, JSON.stringify({ model: 'claude-sonnet-5', tokenUsage: { inputTokens: 100, outputTokens: 20 } }));
  write(settings.replace('.settings.json', '.jsonl'), JSON.stringify({ type: 'session_start', cwd: '/srv/droid-project' }) + '\n');
  const then = new Date('2026-11-20T10:00:00Z');
  for (const file of [settings, settings.replace('.settings.json', '.jsonl')]) fs.utimesSync(file, then, then);
  process.env.FAKE_REMOTE_HOME = home;
  process.env.FAKE_SSH_ARGS = path.join(base, 'args.txt');
  t.after(() => { delete process.env.FAKE_REMOTE_HOME; delete process.env.FAKE_SSH_ARGS; });
  const remoteDir = path.join(base, 'remote');
  const server = { id: remote.hostId('droid-box'), host: 'droid-box' };
  const dir = path.join(remoteDir, server.id);
  await remote.sync({ host: server.host, dir, ssh: fakeSsh(base) });
  assert.deepEqual(tree(dir), ['.factory/sessions/-srv-droid-project/drd-1.jsonl', '.factory/sessions/-srv-droid-project/drd-1.settings.json']);
  // The mirror keeps the time the tar header carries, not the time of the sync.
  assert.equal(fs.statSync(path.join(dir, '.factory', 'sessions', '-srv-droid-project', 'drd-1.settings.json')).mtimeMs, then.getTime());
  const rows = [];
  await createImporter({ home: path.join(base, 'local-home'), env: {}, platform: process.platform, extraRoots: remote.extraRoots(remoteDir, [server]),
    commit: ({ rows: batch = [] }) => { rows.push(...batch); } }).runOnce();
  assert.deepEqual(rows.filter((row) => row.source === 'droid').map((row) => [row.at, row.project, row.account]), [[then.toISOString(), 'droid-project', 'droid-box']]);
});

test('an archive cut between entries is not a good sync', { skip: !posix }, async (t) => {
  const base = tmp(t);
  const cut = path.join(base, 'cut.tar');
  fs.writeFileSync(cut, entry('.claude/projects/a/s.jsonl', 'one\n'));
  const ssh = standIn(base, `cat '${cut}'\nexit 137`);
  await assert.rejects(remote.sync({ host: 'box', dir: path.join(base, 'mirror'), ssh }), /code 137/);
  // A full archive with a late non-zero exit, like tar's "file changed as we read it", still counts.
  fs.appendFileSync(cut, END);
  const kept = await remote.sync({ host: 'box', dir: path.join(base, 'mirror'), ssh: standIn(base, `cat '${cut}'\nexit 1`) });
  assert.equal(kept.files, 1);
});

test('a slow sync that keeps sending is not cut by the time limit', { skip: !posix }, async (t) => {
  const base = tmp(t);
  // About two seconds in all, with a pause under the limit between parts.
  const ssh = standIn(base, `for part in '${base}'/part-*; do [ -f "$part" ] || exit 0; cat "$part"; sleep 0.4; done`);
  // A script just written can take seconds to start the first time on a busy Mac, so it runs once before it is timed.
  execFileSync(ssh);
  const parts = [entry('.claude/projects/a/1.jsonl', 'one\n'), entry('.claude/projects/a/2.jsonl', 'two\n'), entry('.claude/projects/a/3.jsonl', 'three\n'),
    entry('.claude/projects/a/4.jsonl', 'four\n'), END];
  parts.forEach((part, index) => fs.writeFileSync(path.join(base, `part-${index}`), part));
  const result = await remote.sync({ host: 'box', dir: path.join(base, 'mirror'), ssh, limit: 1500 });
  assert.equal(result.files, 4);
  // Silence longer than the limit still ends the sync.
  await assert.rejects(remote.sync({ host: 'box', dir: path.join(base, 'mirror'), ssh: standIn(base, 'exec sleep 3'), limit: 1000 }), /did not answer in time/);
});

test('a server\'s plan limit readings are dropped before they are stored, and a local folder\'s stay', () => {
  const servers = [{ id: remote.hostId('devbox'), host: 'devbox' }];
  const own = { seat: 'a', windows: [] };
  const added = { seat: 'b', account: 'work', isDefault: false, windows: [] };
  const server = { seat: 'c', account: 'devbox', isDefault: false, windows: [] };
  assert.deepEqual(remote.localLimits({ codex: [own, added, server], claude: server, copilot: null }, servers),
    { codex: [own, added], claude: [], copilot: [] });
  assert.equal(remote.localLimits(null, servers), null);
  assert.deepEqual(remote.localLimits({ codex: own }, []), { codex: [own] });
});

test('the app runs the system\'s own ssh at a fixed path, never one found through PATH', () => {
  assert.ok(path.isAbsolute(remote.systemSsh()));
  assert.match(remote.systemSsh(), process.platform === 'win32' ? /OpenSSH[\\/]ssh\.exe$/ : /\/ssh$/);
});

test('sync skips files with auth in the name while copying normal session files', { skip: !posix }, async (t) => {
  assert.equal(remote.allowed('.codex/sessions/auth.jsonl'), null);
  assert.equal(remote.allowed('.claude/projects/x/auth-cache.jsonl'), null);
  assert.ok(remote.remoteCommand().includes('! -iname \\*auth\\*'));
  const normalCodex = '.codex/sessions/2026/12/06/rollout-2026-12-06.jsonl';
  const normalClaude = '.claude/projects/x/550e8400-e29b-41d4-a716-446655440000.jsonl';
  assert.equal(remote.allowed(normalCodex), normalCodex);
  assert.equal(remote.allowed(normalClaude), normalClaude);

  const base = tmp(t);
  const tar = path.join(base, 'sync.tar');
  const mirror = path.join(base, 'mirror');
  const data = Buffer.concat([
    entry('.codex/sessions/auth.jsonl', '{"secret":1}\n'),
    entry('.claude/projects/x/auth-cache.jsonl', '{"secret":2}\n'),
    entry(normalCodex, '{"type":"session_meta"}\n'),
    entry(normalClaude, '{"type":"assistant"}\n'),
    END,
  ]);
  fs.writeFileSync(tar, data);
  const res = await remote.sync({ host: 'box', dir: mirror, ssh: standIn(base, `cat '${tar}'`) });
  assert.equal(res.files, 2);
  assert.deepEqual(tree(mirror), [normalClaude, normalCodex].sort());
});
