'use strict';

// Remote servers over SSH. A sync runs the person's own ssh, asks the server for a tar stream of the usage logs named
// in ALLOW, and writes them into <userData>/remote/<id>/, laid out like a home folder. The importers then read that
// folder as extra folders labelled with the host. Nothing is ever written on the server.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const mirrors = require('./remote-mirrors.cjs');

// The only folders asked for, relative to the server's home, taken from each importer's default location on Linux.
// root is the folder handed to that importer as an extra folder, from which it finds dir itself.
// Additional tools use exact paths and grouped databases in remote-mirrors.cjs.
const ALLOW = [
  { source: 'claude-code', dir: '.claude/projects', root: '.claude', suffixes: ['.jsonl'] },
  { source: 'claude-code', dir: '.config/claude/projects', root: '.config/claude', suffixes: ['.jsonl'] },
  { source: 'codex', dir: '.codex/sessions', root: '.codex', suffixes: ['.jsonl', '.jsonl.zst'] },
  { source: 'codex', dir: '.codex/archived_sessions', root: '.codex', suffixes: ['.jsonl', '.jsonl.zst'] },
  { source: 'gemini', dir: '.gemini/tmp', root: '.gemini', suffixes: ['.json', '.jsonl'] },
  { source: 'qwen', dir: '.qwen/projects', root: '.qwen', suffixes: ['.jsonl'] },
  { source: 'openclaude', dir: '.openclaude/projects', root: '.openclaude', suffixes: ['.jsonl'] },
  { source: 'command-code', dir: '.commandcode/projects', root: '.commandcode', suffixes: ['.jsonl'] },
  { source: 'pi', dir: '.pi/agent/sessions', root: '', suffixes: ['.jsonl'] },
  { source: 'pi', dir: '.omp/agent/sessions', root: '', suffixes: ['.jsonl'] },
  { source: 'deepseek-harness', dir: '.dsh/sessions', root: '.dsh', suffixes: ['.jsonl', '.jsonl.zstd'] },
  { source: 'grok-build', dir: '.grok/sessions', root: '.grok', suffixes: ['.jsonl'] },
  { source: 'kimi', dir: '.kimi-code/sessions', root: '.kimi-code', suffixes: ['.jsonl', '.json'] },
  { source: 'kimi', dir: '.kimi/sessions', root: '.kimi', suffixes: ['.jsonl', '.json'] },
  { source: 'mux', dir: '.mux/sessions', root: '.mux', suffixes: ['.jsonl'] },
  { source: 'mux', dir: '.xum/sessions', root: '.xum', suffixes: ['.jsonl'] },
  // The .jsonl transcript next to each settings file names the session's folder.
  { source: 'droid', dir: '.factory/sessions', root: '.factory', suffixes: ['.settings.json', '.jsonl'] },
  { source: 'augment', dir: '.augment/sessions', root: '.augment', suffixes: ['.json'] },
  { source: 'amp', dir: '.local/share/amp/threads', root: '.local/share/amp', suffixes: ['.json'] },
];
const SUFFIXES = [...new Set(ALLOW.flatMap((entry) => entry.suffixes))];

// Never copied, wherever they sit: login files by name, and any name that looks like a key or a token.
const DENY_NAMES = ['.credentials.json', 'auth.json', 'oauth_creds.json', 'google_accounts.json', 'secrets.json', 'session.json', '.claude.json'];
const DENY_PARTS = ['auth', 'oauth', 'token', 'secret', 'credential', 'keychain', '.env', '.pem', '.key', 'id_rsa', 'id_ed25519'];
function denied(name) {
  const lower = String(name).toLowerCase();
  // A Mac's tar adds a "._name" file for a file's extended attributes, which is not a log.
  if (lower.startsWith('._')) return true;
  return DENY_NAMES.includes(lower) || DENY_PARTS.some((part) => lower.includes(part));
}

// The relative path a file is saved under, or null when it must not be saved. Every archive entry and nothing else
// goes through here: no absolute path, no "..", only allowlisted folders and log file types, never a login file.
function allowed(name) {
  // A backslash or a colon would mean a different path on Windows than the one checked here.
  if (typeof name !== 'string' || name.length > 1024 || /[\0\\:]/.test(name)) return null;
  const rel = name.replace(/^(\.\/)+/, '');
  const parts = rel.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  if (denied(parts.at(-1))) return null;
  if (mirrors.isPlain(rel) || mirrors.isDatabase(rel)) {
    return parts.some(part => denied(part) || /[\x00-\x1f]|(?:[. ]$)/.test(part)) ? null : rel;
  }
  const entry = ALLOW.find((found) => rel.startsWith(found.dir + '/'));
  if (!entry || !entry.suffixes.some((suffix) => rel.endsWith(suffix))) return null;
  return rel;
}

// Letters and digits, "." for domain names, "-" and "_" for aliases, "@" between user and host, ":" for IPv6
// addresses. Nothing a shell or ssh's own option parser gives a meaning to.
const HOST = /^[A-Za-z0-9._:-]+$/;
function checkHost(value) {
  const host = typeof value === 'string' ? value : '';
  const bad = (why) => { throw new Error(why); };
  if (!host) bad('Type the server as you use it with ssh, like myserver or user@host.');
  if (host.length > 253) bad('That server name is too long.');
  const parts = host.split('@');
  if (parts.length > 2 || !parts.every((part) => HOST.test(part))) bad('A server name can only hold letters, digits and . _ - : with one @ after the user name.');
  if (parts.some((part) => part.startsWith('-'))) bad('A server name cannot start with a dash.');
  // "box:2222" is a port, which ssh would read as part of the name. IPv6 such as ::1 has two colons or more.
  if (/^[^:]*:\d+$/.test(parts.at(-1))) bad(SAY.port);
  return host;
}

// The mirror folder's name: readable, safe on every file system, and different for hosts that differ only in case or
// in a character that had to be replaced.
function hostId(host) {
  return `${host.replace(/[^A-Za-z0-9.-]/g, '_').slice(0, 60)}-${createHash('sha256').update(host).digest('hex').slice(0, 8)}`;
}

// The ledger keeps 128 characters of a label, so a longer host goes by its folder name.
const labelOf = (server) => (server.host.length > 128 ? server.id : server.host);

// What the server's shell runs. It is built only from the lists above and one number, never from anything typed.
// sh -c keeps it the same under any login shell. find names plain files only, so a link is never followed.
// shortcut: needs find and tar with --null on the server (GNU, BSD), a BusyBox tar fails with a plain error, add a
// newline separated list when someone needs it.
function remoteCommand(minutes, backfill = new Set()) {
  const names = SUFFIXES.map((suffix) => `-name \\*${suffix}`).join(' -o ');
  const skip = [...DENY_NAMES.map((name) => `! -iname ${name}`), ...DENY_PARTS.map((part) => `! -iname \\*${part}\\*`)].join(' ');
  const newer = Number.isInteger(minutes) && minutes > 0 ? ` -mmin -${minutes}` : '';
  const legacy = `find ${ALLOW.map((entry) => entry.dir).join(' ')} -type f \\( ${names} \\) `;
  const denyTree = [skip, ...DENY_NAMES.map(name => `! -ipath \\*/${name}/\\*`),
    ...DENY_PARTS.map(part => `! -ipath \\*/\\*${part}\\*/\\*`), '! -iname \\._\\*', '! -ipath \\*/\\._\\*/\\*'].join(' ');
  return mirrors.command(legacy, newer, skip, denyTree, backfill);
}

// A key file the person chose: an absolute path to a plain file that exists. Only its path is checked, the key is never
// read. Nothing in the message names the path, so it never reaches a log.
function checkKey(value) {
  if (value == null || value === '') return null;
  const bad = () => { throw new Error('Choose the key file again. It must be a file that exists on this computer.'); };
  if (typeof value !== 'string' || value.length > 4096 || value.startsWith('-') || value.includes('\0') || !path.isAbsolute(value)) bad();
  // A network path (\\host\share, //host, \??\UNC) would make stat and ssh reach out over SMB with the Windows login.
  if (/^[\\/]{2}/.test(value) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(value))) bad();
  try { if (!fs.statSync(value).isFile()) bad(); } catch { bad(); }
  return value;
}

// BatchMode means ssh never asks for a password, a passphrase or a host key. "--" ends the options, so the host can
// never be read as one. Forwardings from the person's ssh config are left out, as a sync needs none. A chosen key goes
// in as its own argument, and IdentitiesOnly keeps ssh to that key.
function sshArgs(host, minutes, key, backfill) {
  const file = checkKey(key);
  return ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
    '-o', 'ClearAllForwardings=yes', ...(file ? ['-i', file, '-o', 'IdentitiesOnly=yes'] : []), '--', checkHost(host), remoteCommand(minutes, backfill)];
}

// The connection test: logs in and checks that tar and find take the options a sync uses. It prints nothing and
// writes nothing. A BusyBox tar fails here, before the server is saved.
const PROBE = "sh -c 'tar -cf - --null -T /dev/null >/dev/null && find . -maxdepth 0 -type f -print0 >/dev/null'";

const BAD_ARCHIVE = 'The server sent something that is not a file archive. A message printed by its shell profile can cause this.';

function headerName(head) {
  const field = (from, to) => { const end = head.indexOf(0, from); return head.toString('utf8', from, end === -1 || end > to ? to : end); };
  // Only the POSIX format has a prefix field. GNU tar keeps times there and sends long names in an L entry.
  const prefix = head.toString('latin1', 257, 263) === 'ustar\0' ? field(345, 500) : '';
  return prefix ? `${prefix}/${field(0, 100)}` : field(0, 100);
}

function paxPath(data) {
  let found = null;
  for (let at = 0; at < data.length;) {
    const space = data.indexOf(0x20, at);
    const length = Number(data.toString('latin1', at, space));
    if (space === -1 || !Number.isInteger(length) || length <= space - at) break;
    const record = data.toString('utf8', space + 1, at + length - 1);
    if (record.startsWith('path=')) found = record.slice(5);
    at += length;
  }
  return found;
}

// True when dir, with every link resolved, still sits inside root.
function within(root, dir) {
  try {
    const rel = path.relative(fs.realpathSync(root), fs.realpathSync(dir));
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

// Reads a tar stream and saves only plain files that allowed() names, under dir. Links, folders and devices in the
// archive are never created, so nothing in it can point outside dir.
// A file is written over the old copy in place and cut to its new size at the end. A log only grows, so the importer's
// saved position stays right and it reads just the new lines.
async function extract(stream, dir, staged) {
  const source = stream[Symbol.asyncIterator]();
  let buf = Buffer.alloc(0);
  const more = async () => {
    const { value, done } = await source.next();
    if (done) return false;
    buf = buf.length ? Buffer.concat([buf, value]) : value;
    return true;
  };
  // Passes size bytes to sink, then skips the padding up to the next 512 byte block.
  const body = async (size, sink) => {
    let data = size;
    let left = size + ((512 - (size % 512)) % 512);
    while (left > 0) {
      if (!buf.length && !(await more())) throw new Error(BAD_ARCHIVE);
      const part = buf.subarray(0, Math.min(left, buf.length));
      buf = buf.subarray(part.length);
      if (sink && data > 0) await sink(part.subarray(0, Math.min(data, part.length)));
      data -= part.length;
      left -= part.length;
    }
  };
  const result = { files: 0, bytes: 0, skipped: 0, ended: false };
  if (staged) Object.assign(result, { oversized: 0, torn: 0 });
  let longName = null;
  for (;;) {
    while (buf.length < 512 && await more());
    if (!buf.length) break;
    if (buf.length < 512) throw new Error(BAD_ARCHIVE);
    const head = buf.subarray(0, 512);
    buf = buf.subarray(512);
    if (head.every((byte) => byte === 0)) {
      result.ended = true;
      break;
    }
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : head[i];
    const size = parseInt(head.toString('latin1', 124, 136).split('\0')[0].trim() || '0', 8);
    const mtime = Number.parseInt(head.toString('latin1', 136, 148).split('\0')[0].trim() || '0', 8);
    if (sum !== parseInt(head.toString('latin1', 148, 156).split('\0')[0].trim(), 8) || !Number.isSafeInteger(size) || size < 0) throw new Error(BAD_ARCHIVE);
    const type = String.fromCharCode(head[156]);
    if (type === 'L' || type === 'x') {
      // The next entry's name when it is longer than the header holds: GNU sends L, POSIX sends x.
      if (size > 65536) throw new Error(BAD_ARCHIVE);
      const chunks = [];
      await body(size, (part) => { chunks.push(Buffer.from(part)); });
      const data = Buffer.concat(chunks);
      longName = type === 'L' ? data.toString('utf8').split('\0')[0] : paxPath(data) ?? longName;
      continue;
    }
    const rel = type === '0' || type === '\0' ? allowed(longName ?? headerName(head)) : null;
    longName = null;
    const database = rel && mirrors.isDatabase(rel);
    const oversized = rel && size > mirrors.MAX_FILE && (database || mirrors.isPlain(rel));
    if (!rel || (database && !staged) || oversized) {
      if (oversized && staged) {
        result.oversized++;
        if (database) staged.skip(rel);
      }
      result.skipped += 1;
      await body(size);
      continue;
    }
    const file = database ? await staged.file(rel, size) : path.join(dir, ...rel.split('/'));
    await fsp.mkdir(path.dirname(file), { recursive: true });
    // A link already inside the mirror must not lead a write out of it.
    if (!within(dir, path.dirname(file))) throw new Error('The folder for this server holds a link that leads outside it. Remove the server and add it again.');
    const handle = await fsp.open(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      let at = 0;
      await body(size, async (part) => {
        let written = 0;
        while (written < part.length) {
          const { bytesWritten } = await handle.write(part, written, part.length - written, at);
          if (!bytesWritten) throw new Error('Could not save a file from the server.');
          written += bytesWritten;
          at += bytesWritten;
        }
      });
      await handle.truncate(size);
      // The server's file time, as an importer such as Droid's dates usage by it. Entries arrive in stream order and are
      // written one at a time, so NOSONAR marks this wait inside the loop as meant.
      if (mtime > 0) await handle.utimes(mtime, mtime); // NOSONAR
    } finally {
      await handle.close();
    }
    if (!database) {
      result.files += 1;
      result.bytes += size;
    }
  }
  // The rest of the stream is read to its end so ssh can finish.
  while (await more()) buf = Buffer.alloc(0);
  return result;
}

// ssh's own words for why it could not connect, as a plain sentence for the server's row. Each sentence is fixed, so
// steps() can tell which failure it was.
const SAY = {
  changedKey: 'The server\'s host key changed since this computer last connected. Usage Harbor will not connect until you find out why.',
  newKey: 'This computer does not trust the server\'s host key yet. Connect once in a terminal first, then sync again.',
  newKeyTest: 'This computer does not trust the server\'s host key yet. Connect once in a terminal first, then press Test connection again.',
  login: 'The server refused the login. Usage Harbor needs key based SSH that never asks for a password. Choose the key file you use with ssh -i. If it works in your terminal but not here, your ssh agent is set only in your shell, so add IdentityAgent for this host to ~/.ssh/config.',
  timeout: 'The server did not answer in time.',
  noHost: 'No server with that name was found.',
  refused: 'The server refused the connection.',
  noRoute: 'The server could not be reached from this network.',
  noSsh: 'ssh was not found on this computer. Install OpenSSH, then sync again.',
  noSshTest: 'ssh was not found on this computer. Install OpenSSH, then press Test connection again.',
  port: 'A port needs a Host entry with Port in ~/.ssh/config. Add one and type its name.',
  printed: 'The server printed text when ssh logged in. A sync would read it as part of the files and fail. A message printed by its shell profile can cause this.',
};

// test is true for Test connection, so the words say what to press next there.
function explain(stderr, code, test = false, stdout = '') {
  const said = String(stderr);
  if (/host identification has changed/i.test(said)) return SAY.changedKey;
  if (/host key verification failed|no matching host key/i.test(said)) return test ? SAY.newKeyTest : SAY.newKey;
  const denied = test ? /^(?:[^@\s]+@[^@\s]+: )?permission denied \([^\r\n)]+\)\.?\r?$/im : /permission denied/i;
  if (denied.test(said) || /too many authentication failures/i.test(said)) return SAY.login;
  if (/timed out|timeout/i.test(said)) return SAY.timeout;
  if (/could not resolve hostname|name or service not known/i.test(said)) return SAY.noHost;
  if (/connection refused/i.test(said)) return SAY.refused;
  if (/no route to host|network is unreachable/i.test(said)) return SAY.noRoute;
  // ssh names the key file in its warnings about it ("Load key", "Identity file", "Permissions 0644 for"), so those
  // lines never become error text. A key warning without other diagnostics still gets key help.
  const keyWarning = /load key|identity file|private key|permissions 0?\d+ for/i;
  const lines = said.trim().split(/\r?\n/).filter(Boolean);
  const output = test && stdout.trim() ? [...stdout.trim().split(/\r?\n/), ...lines] : lines;
  const last = output.findLast((line) => !keyWarning.test(line) && !/^@+$/.test(line));
  if (!last && (test ? lines.some((line) => keyWarning.test(line)) : lines.length)) return SAY.login;
  if (test && !last) {
    const printed = output.length ? 'no diagnostic text' : 'nothing';
    return `The test failed (ssh ended with code ${code}). ssh printed ${printed}.`;
  }
  return `The ${test ? 'test' : 'sync'} failed${last ? `: ${last.slice(0, 200)}` : ` (ssh ended with code ${code}).`}`;
}

// A path as one shell word, for a command the person copies into a terminal. On Windows the backslashes stay bare and
// a path that needs quoting gets double quotes, which both cmd and PowerShell read.
// shortcut: a Windows path holding $ or a backtick is expanded by PowerShell inside double quotes, fix when someone has one.
const word = (value, platform) => (platform === 'win32'
  ? (/^[\w@%+=:,.\\/~-]+$/.test(value) ? value : `"${value}"`)
  : (/^[\w@%+=:,./~-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`));

// Numbered steps for a failure, built only from the host typed and the key chosen. Each is { text, command }.
// A message this module did not write gets none. row is a saved server's row, which retries with Sync now.
function steps(message, { host, key, row = false, platform = process.platform }) {
  const keyArgs = key ? `-i ${word(key, platform)} ` : '';
  const again = { text: row ? 'Press Sync now.' : 'Press Test connection again.' };
  const kind = Object.keys(SAY).find((name) => SAY[name] === message) ?? (/^The (sync|test) failed: .*\b(find|tar)\b/.test(message) ? 'tools' : null);
  switch (kind) {
    case 'login': return [
      { text: 'In a terminal, run this. It must finish without asking for a password.', command: `ssh ${keyArgs}${host} true` },
      { text: platform === 'darwin' ? 'If it asks for a passphrase, add the key to your agent, which keeps it in your keychain.' : 'If it asks for a passphrase, add the key to your agent.',
        command: `ssh-add ${platform === 'darwin' ? '--apple-use-keychain ' : ''}${key ? word(key, platform) : ''}`.trimEnd() },
      { text: row ? 'Remove this server, then add it again with that key file.' : 'Choose that key file here and press Test connection again.' }];
    case 'newKey': case 'newKeyTest': return [
      { text: 'Run this once in a terminal. Check the fingerprint it shows with the server\'s owner, then answer yes.', command: `ssh ${host}` }, again];
    case 'changedKey': return [
      { text: 'Do not connect yet. A changed host key can mean the server was rebuilt, or that someone is in the middle of the connection.' },
      { text: 'Ask the server\'s owner whether its key changed. Usage Harbor never changes your known hosts for you.' }];
    case 'timeout': case 'noHost': case 'refused': case 'noRoute': return [
      { text: 'Check the address, your network and your VPN.' },
      { text: 'A server on another port needs a Host entry with Port in ~/.ssh/config. Type that entry\'s name here.' }, again];
    case 'noSsh': case 'noSshTest': return [
      { text: platform === 'win32' ? 'Install the OpenSSH client. It is under Settings, System, Optional features.' : 'Install the OpenSSH client with your system\'s package manager.' }, again];
    case 'port': return [
      { text: 'ssh takes the port separately.' },
      { text: 'Add a Host entry with HostName and Port to your ssh config.' },
      { text: 'Type that Host name here.' }];
    case 'printed': return [
      { text: 'In a terminal, run this. It must print nothing.', command: `ssh ${keyArgs}${host} true` },
      { text: 'On the server, make the shell profile, such as ~/.bashrc, print only in an interactive shell.' }, again];
    case 'tools': return [
      { text: 'The server\'s find or tar lacks options a sync needs. A BusyBox system, such as Alpine, has this.' },
      { text: 'Install GNU tar and findutils on the server.' }, again];
    default: return null;
  }
}

const SYNC_LIMIT = 15 * 60000;

// The system's own ssh at a fixed place, never one looked up through PATH, so a program dropped into a folder on PATH
// cannot stand in for it. shortcut: only the usual install places, add one when a system keeps ssh elsewhere.
const SSH = process.platform === 'win32'
  ? [path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')]
  : ['/usr/bin/ssh', '/run/current-system/sw/bin/ssh'];
const systemSsh = () => SSH.find((file) => fs.existsSync(file)) ?? SSH[0];

// Copies what changed since the last good sync (a time in ms, or nothing for everything) into dir.
// ssh is the program to run: tests pass a stand-in, the app always uses the system's ssh.
async function sync({ host, key, dir, since, ssh = systemSsh(), signal, now = Date.now(), limit = SYNC_LIMIT, publish = install => install() }) {
  if (mirrors.pending(dir)) await publish(() => mirrors.recover(dir));
  // Two spare minutes cover a file written while the last sync was reading.
  const minutes = since ? Math.ceil((now - since) / 60000) + 2 : null;
  const backfill = since ? mirrors.backfill(dir, since) : undefined;
  return new Promise((resolve, reject) => {
    const child = spawn(ssh, sshArgs(host, minutes, key, backfill), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, signal });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, limit);
    // The limit counts only silence, so a long first sync that keeps sending can finish.
    child.stdout.on('data', () => timer.refresh());
    const proof = mirrors.sourceProof();
    const staged = mirrors.staging(dir);
    let failed = null;
    child.stderr.on('data', proof.add);
    const exit = new Promise((done) => {
      child.on('error', (error) => { failed = error; done(null); });
      child.on('close', (code) => done(code));
    });
    const saved = extract(child.stdout, dir, staged).catch((error) => { child.kill(); return error; });
    Promise.all([exit, saved]).then(async ([code, result]) => {
      clearTimeout(timer);
      if (failed?.code === 'ENOENT') throw new Error(SAY.noSsh);
      if (failed) throw new Error(failed.name === 'AbortError' ? 'The sync was stopped.' : `ssh could not start: ${failed.message}`);
      if (timedOut) throw new Error(SAY.timeout);
      // 255 is ssh's own failure. tar ends with 1 when a log grew while it was read, which still leaves a good copy.
      if (code === 255) throw new Error(explain(proof.stderr, code));
      if (result instanceof Error) throw result;
      // Without the archive's end blocks the stream was cut, and files not yet sent would never be asked for again.
      const ready = await staged.prepare(proof, result.ended, allowed, result);
      if (code !== 0 && (!result.ended || (!result.files && !result.torn && !ready.length))) throw new Error(explain(proof.stderr, code));
      if (ready.length) await publish(() => staged.publish(ready, result));
      result.oversized += proof.oversized;
      return result;
    }).finally(() => staged.close()).then(resolve, error => {
      reject(error?.path ? new Error('Could not save files from the server. Check the app data folder and its permissions.') : error);
    });
  });
}

// Logs in with the same options as a sync and runs PROBE, so a server is saved only once a sync can work. Resolves
// with nothing, or rejects with the sentence steps() reads.
function probe({ host, key, ssh = systemSsh(), signal, limit = 30000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(ssh, [...sshArgs(host, null, key).slice(0, -1), PROBE], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, signal });
    let timedOut = false;
    // PROBE prints nothing, so any output came from the login and would come before a sync's archive too.
    let stdout = '';
    child.stdout.on('data', (chunk) => { if (stdout.length < 8192) stdout += chunk; });
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, limit);
    let stderr = '';
    child.stderr.on('data', (chunk) => { if (stderr.length < 8192) stderr += chunk; });
    // A failed start also ends in close, and the first reject wins.
    child.on('error', (error) => {
      if (error.code === 'ENOENT') reject(new Error(SAY.noSshTest));
      else reject(new Error(error.name === 'AbortError' ? 'The test was stopped.' : `ssh could not start: ${error.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && !stdout) resolve();
      else reject(new Error(timedOut ? SAY.timeout : code === 0 ? SAY.printed : explain(stderr, code, true, stdout)));
    });
  });
}

// Plan limit readings found in a server's logs are not this computer's accounts, so they are dropped before they are
// stored. Otherwise a server would show up as another local seat and the switch card would offer to leave it.
function localLimits(limits, servers) {
  if (!limits) return limits;
  const labels = new Set((servers ?? []).map(labelOf));
  return Object.fromEntries(Object.entries(limits).map(([source, value]) => [source, [value].flat().filter((one) => one && !labels.has(one.account))]));
}

// One extra folder per tool found in a server's mirror, labelled with the host. A tool is listed only when its folder
// is there, because an importer handed a folder without it would read the whole mirror.
function extraRoots(remoteDir, servers) {
  const roots = new Map();
  for (const server of servers ?? []) {
    const base = path.join(remoteDir, server.id);
    const sqlite = mirrors.pending(base) ? [] : mirrors.SQLITE;
    for (const entry of [...ALLOW, ...mirrors.PLAIN, ...sqlite]) {
      if (!fs.existsSync(path.join(base, ...entry.dir.split('/')))) continue;
      if (entry.fileRoot) {
        for (const file of mirrors.extraFiles(entry, base)) {
          roots.set(`${entry.source}\n${file}`, { source: entry.source, path: file, label: labelOf(server) });
        }
        continue;
      }
      const root = { source: entry.source, path: path.join(base, ...entry.root.split('/').filter(Boolean)), label: labelOf(server) };
      roots.set(`${root.source}\n${root.path}`, root);
    }
  }
  return [...roots.values()];
}

function skipNote({ oversized, torn }) {
  const size = oversized === 1 ? 'Skipped one file larger than 200 MB.'
    : oversized > 1 ? 'Skipped ' + oversized + ' files larger than 200 MB.' : '';
  const incomplete = torn === 1 ? 'Skipped one database copy that changed or could not be read. The next sync will retry.'
    : torn > 1 ? 'Skipped ' + torn + ' database copies that changed or could not be read. The next sync will retry.' : '';
  return [size, incomplete].filter(Boolean).join(' ') || null;
}

// Deletes one server's mirror, and only a folder that sits directly inside remoteDir.
function removeMirror(remoteDir, id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9._-]+$/.test(id) || id === '.' || id === '..') throw new Error('Unknown server.');
  const target = path.resolve(remoteDir, id);
  if (path.dirname(target) !== path.resolve(remoteDir)) throw new Error('Unknown server.');
  let stat;
  try { stat = fs.lstatSync(target); } catch { return; }
  // A link is taken away itself, never the folder it points to.
  if (stat.isSymbolicLink()) return fs.unlinkSync(target);
  if (path.dirname(fs.realpathSync(target)) !== fs.realpathSync(remoteDir)) throw new Error('Unknown server.');
  fs.rmSync(target, { recursive: true, force: true });
}

module.exports = { ALLOW, DENY_NAMES, DENY_PARTS, allowed, denied, checkHost, checkKey, hostId, labelOf, remoteCommand, sshArgs, PROBE, extract, explain, steps, sync, probe, extraRoots, skipNote, removeMirror, recover: mirrors.recover, localLimits, systemSsh };
