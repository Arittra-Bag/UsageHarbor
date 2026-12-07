'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const MAX_FILE = 200_000_000;
const SIDECARS = ['', '-wal', '-shm'];

// The default Linux locations that the importers accept as extra folders.
const PLAIN = [
  ...['.vscode-server', '.vscode-server-insiders'].flatMap(server =>
    ['saoudrizwan.claude-dev', 'rooveterinaryinc.roo-cline', 'kilocode.kilo-code'].map(extension => {
      const root = server + '/data/User';
      return { source: 'cline', root, dir: root + '/globalStorage/' + extension + '/tasks',
        names: ['*/ui_messages.json', '*/api_conversation_history.json'] };
    })),
  ...['manicode', 'manicode-dev', 'manicode-staging'].map(name => {
    const root = '.config/' + name;
    return { source: 'codebuff', root, dir: root + '/projects', names: ['*/chats/*/chat-messages.json'] };
  }),
  { source: 'mistral-vibe', root: '.vibe', dir: '.vibe/logs/session', names: [
    '*/meta.json', '*/agents/*/meta.json', 'unified/*/meta.json', 'unified/*/CURRENT', 'unified/*/journal/*.jsonl',
    'unified/*/generations/*/projection-state.json', 'unified/*/generations/*/runtime-state.json',
  ] },
  { source: 'jcode', root: '.jcode', dir: '.jcode/sessions', names: ['session_*.json', 'session_*.journal.jsonl'] },
  ...['IBM Bob', 'Bob-IDE'].map(app => {
    const root = '.config/' + app;
    return { source: 'ibm-bob', root, dir: root + '/User/globalStorage/ibm.bob-code/tasks',
      names: ['*/ui_messages.json', '*/api_conversation_history.json'] };
  }),
  { source: 'fx', root: '.fx', dir: '.fx/sessions', names: ['*/usage-v2.json'] },
  { source: 'muse-code', root: '.local/share/muse', dir: '.local/share/muse/sessions', names: [
    '*/*/*/*/session.jsonl', '*/*/*/*/subagent/*/session.jsonl',
  ] },
];

const SQLITE = [
  { source: 'opencode', dir: '.local/share/opencode', names: ['opencode.db'], channel: 'opencode-[A-Za-z0-9._-][A-Za-z0-9._-]*\\.db', fileRoot: true },
  { source: 'kilo-cli', root: '.local/share', dir: '.local/share/kilo', names: ['kilo.db'], channel: 'kilo-[^/.][^/.]*\\.db' },
  { source: 'goose', root: '.local/share/goose', dir: '.local/share/goose/sessions', names: ['sessions.db'] },
  { source: 'hermes', root: '.hermes', dir: '.hermes', names: ['state.db', 'profiles/*/state.db'] },
  { source: 'openclaw', root: '.openclaw', dir: '.openclaw/agents', names: ['*/agent/openclaw-agent.sqlite'] },
  { source: 'copilot', root: '', dir: '.copilot', names: ['session-store.db'] },
  ...['.forge', 'forge'].map(dir => ({ source: 'forge', root: dir, dir, names: ['.forge.db'] })),
  { source: 'devin-cli', root: '.local/share', dir: '.local/share/devin/cli', names: ['sessions.db'] },
  { source: 'mimo-code', root: '.local/share', dir: '.local/share/mimocode', names: ['mimocode.db'], channel: 'mimocode-[A-Za-z0-9._-][A-Za-z0-9._-]*\\.db' },
  { source: 'zcode', root: '.zcode', dir: '.zcode/cli/db', names: ['db.sqlite'] },
];

const literal = name => name.replaceAll('.', '\\.');
const patterns = entry => {
  const names = entry.names.map(name => literal(name).replaceAll('*', '[^/]*'));
  if (entry.channel) names.push(entry.channel);
  return names.map(name => literal(entry.dir) + '/' + name);
};
const regex = pattern => new RegExp('^' + pattern + '$');
const plainPaths = PLAIN.flatMap(patterns).map(regex);
const databasePaths = SQLITE.flatMap(patterns).map(regex);
const mainFile = rel => rel.replace(/-(?:wal|shm)$/, '');
const isDatabase = rel => databasePaths.some(pattern => pattern.test(mainFile(rel)));
const isPlain = rel => plainPaths.some(pattern => pattern.test(rel));

// These are fixed paths or small shell programs generated here. Values discovered by find are separate arguments.
const shell = value => "'" + value.replaceAll("'", "'\\''") + "'";
const find = (entries, deny) => {
  const dirs = [...new Set(entries.map(entry => entry.dir))].map(shell).join(' ');
  const paths = entries.flatMap(patterns).map(pattern => '-regex ' + shell(pattern)).join(' -o ');
  return 'find ' + dirs + ' -type f \\( ' + paths + ' \\) ' + deny;
};
const SOURCE_NOTICE = 'UsageHarborMirror';

function command(legacy, age, skip, deny, backfill) {
  const warning = 'printf ' + shell(SOURCE_NOTICE + ' oversized\\n') + ' >&3';
  const notTooBig = ' \\( -size +' + MAX_FILE + 'c -exec sh -c ' + shell(warning) + ' \\; -o -print0 \\) 3>&2 2>/dev/null';
  const byAge = (entries, run) => (age ? [
    [entries.filter(entry => !backfill.has(entry.dir)), age], [entries.filter(entry => backfill.has(entry.dir)), ''],
  ] : [[entries, '']]).filter(([entries]) => entries.length).map(([entries, newer]) => run(find(entries, deny), newer));
  const plain = [legacy + skip + age + ' -print0 2>/dev/null', ...byAge(PLAIN, (find, newer) => find + newer + notTooBig)].join('; ');
  // Fingerprint each group on both sides of tar. A checkpoint may leave a readable but older database if one of its
  // companions changed while tar was running. Compare the file set, checksums and sizes before publishing any of it.
  const group = 'phase=$1; cutoff=$2; shift 2; for db do ' +
    'set -- "$db"; for suffix in -wal -shm; do file=$db$suffix; ' +
    'if [ ! -L "$file" ] && [ -f "$file" ]; then set -- "$@" "$file"; fi; done; ' +
    (age ? 'if [ -n "$cutoff" ] && [ -z "$(find "$@" -mmin "$cutoff" -print 2>/dev/null)" ]; then continue; fi; ' : '') +
    'if [ -n "$(find "$@" -size +' + MAX_FILE + 'c -print 2>/dev/null)" ]; then ' +
    '[ "$phase" = before ] && ' + warning + '; continue; fi; ' +
    'for file do key=$(printf %s "$file" | od -v -A n -t x1 | tr -d " \\n"); ' +
    'fingerprint=$(cksum < "$file") || continue; ' +
    'printf ' + shell(SOURCE_NOTICE + ' %s %s %s\\n') + ' "$phase" "$key" "$fingerprint" >&3; done; ' +
    'if [ "$phase" = before ]; then printf "%s\\000" "$@"; fi; done; exit 0';
  const databases = byAge(SQLITE, (find, newer) => find + ' -exec sh -c ' + shell(group) +
    ' mirror "$1" ' + shell(newer.split(' ').at(-1)) + ' {} + 3>&2 2>/dev/null').join('; ');
  const scan = 'scan() { ' + databases + '; }; ';
  return 'sh -c ' + shell(scan + '{ ' + plain + '; scan before; } | tar -cf - --null -T -; ' +
    'status=$?; scan after; exit "$status"');
}

function sourceProof() {
  const before = new Map();
  const after = new Map();
  let stderr = '';
  let oversized = 0;
  let partial = '';
  let dropping = false;
  const consume = line => {
    if (line === SOURCE_NOTICE + ' oversized') {
      oversized++;
      return;
    }
    const proof = /^UsageHarborMirror (before|after) ([a-f\d]{2,2048}) (\d+) (\d+)$/.exec(line);
    if (proof) {
      const rel = Buffer.from(proof[2], 'hex').toString('utf8');
      (proof[1] === 'before' ? before : after).set(rel, { checksum: proof[3], size: Number(proof[4]) });
    } else if (stderr.length < 8192) {
      stderr += (line + '\n').slice(0, 8192 - stderr.length);
    }
  };
  return {
    before, after,
    get oversized() { return oversized; },
    get stderr() { return stderr + partial; },
    add(chunk) {
      const lines = (partial + chunk).split('\n');
      partial = lines.pop();
      for (const line of lines) {
        if (!dropping) consume(line);
        dropping = false;
      }
      if (partial.length > 4096) {
        partial = '';
        dropping = true;
      }
    },
  };
}

const INCOMING = '.incoming-';
const JOURNAL = 'publishing.json';
const backupOf = (temp, suffix) => path.join(temp, 'previous' + suffix);
const inside = (base, rel) => path.join(base, ...rel.split('/'));
const present = file => fs.lstatSync(file, { throwIfNoEntry: false });

// A root installed during a partial backfill still needs the unrestricted scan, including after restart.
function backfill(dir, since) {
  return new Set([...PLAIN, ...SQLITE].filter(entry => {
    const stats = present(inside(dir, entry.dir));
    return !stats?.isDirectory() || (stats.birthtimeMs || stats.mtimeMs) > since;
  }).map(entry => entry.dir));
}

function mirrorParent(dir, rel) {
  let folder = dir;
  for (const name of ['', ...rel.split('/').slice(0, -1)]) {
    folder = path.join(folder, name);
    if (!present(folder)) fs.mkdirSync(folder, { mode: 0o700 });
    if (!present(folder)?.isDirectory()) throw new Error('The server’s copy folder contains a link.');
  }
}

function restore(dir, temp, { rel, old }) {
  mirrorParent(dir, rel);
  const file = inside(dir, rel);
  for (const suffix of SIDECARS) {
    const backup = backupOf(temp, suffix);
    if (present(backup)) fs.renameSync(backup, file + suffix);
    else if (!old.includes(suffix)) fs.rmSync(file + suffix, { force: true });
  }
  fs.unlinkSync(path.join(temp, JOURNAL));
}

// Before the first import after a quit, restore a group if its replacement was interrupted.
const incoming = dir => present(dir)?.isDirectory() ? fs.readdirSync(dir, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && entry.name.startsWith(INCOMING)).map(entry => path.join(dir, entry.name)) : [];
const pending = dir => incoming(dir).some(temp => present(path.join(temp, JOURNAL)));

function recover(dir) {
  for (const temp of incoming(dir)) {
    const journal = path.join(temp, JOURNAL);
    if (present(journal)?.isFile()) {
      const saved = JSON.parse(fs.readFileSync(journal, 'utf8'));
      if (typeof saved.rel !== 'string' || mainFile(saved.rel) !== saved.rel || !isDatabase(saved.rel)
          || saved.rel.split('/').some(part => !part || part === '.' || part === '..' || /[\0\\:]/.test(part))
          || !Array.isArray(saved.old) || !saved.old.every(suffix => SIDECARS.includes(suffix))) {
        throw new Error('The server’s database copy could not be restored.');
      }
      restore(dir, temp, saved);
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function install(dir, temp, rel, sizes) {
  mirrorParent(dir, rel);
  const file = inside(dir, rel);
  const old = SIDECARS.filter(suffix => {
    const stat = present(file + suffix);
    if (stat && !stat.isFile()) throw new Error('The server’s copy folder contains a link.');
    return stat;
  });
  const journal = path.join(temp, JOURNAL);
  fs.writeFileSync(journal + '.next', JSON.stringify({ rel, old }), { mode: 0o600, flag: 'wx', flush: true });
  fs.renameSync(journal + '.next', journal);
  try {
    for (const suffix of old) fs.renameSync(file + suffix, backupOf(temp, suffix));
    for (const suffix of SIDECARS) {
      if (sizes.has(rel + suffix)) fs.renameSync(inside(temp, rel + suffix), file + suffix);
    }
    fs.unlinkSync(journal);
  } catch (error) {
    restore(dir, temp, { rel, old });
    throw error;
  }
  for (const suffix of old) fs.rmSync(backupOf(temp, suffix), { force: true });
}

function checkDatabases(files) {
  const folder = __dirname.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(folder, 'importers', 'remote-check.cjs'), { workerData: files });
    const failed = () => reject(new Error('Could not check the server’s database copies.'));
    worker.once('message', resolve);
    worker.once('error', failed);
    worker.once('exit', failed);
  });
}

function staging(dir) {
  const sizes = new Map();
  const invalid = new Set();
  let temp;
  return {
    async file(rel, size) {
      if (!temp) {
        await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
        if (!(await fsp.lstat(dir)).isDirectory()) throw new Error('The server’s copy folder contains a link.');
        temp = await fsp.mkdtemp(path.join(dir, INCOMING));
      }
      if (sizes.has(rel)) invalid.add(mainFile(rel));
      sizes.set(rel, size);
      return inside(temp, rel);
    },
    skip(rel) { invalid.add(mainFile(rel)); },
    async prepare(proof, complete, allowed, result) {
      const names = [...sizes.keys(), ...proof.before.keys(), ...proof.after.keys()];
      const groups = new Set(names.filter(rel => allowed(rel) === rel && isDatabase(rel)).map(mainFile));
      const candidates = [];
      for (const rel of groups) {
        const members = SIDECARS.map(suffix => rel + suffix);
        const stable = complete && !invalid.has(rel) && sizes.has(rel) && members.every(member => {
          const before = proof.before.get(member);
          const after = proof.after.get(member);
          return before ? after?.checksum === before.checksum && after.size === before.size && sizes.get(member) === before.size
            : !after && !sizes.has(member);
        });
        if (stable) candidates.push({ rel, members: members.filter(member => sizes.has(member)),
          file: inside(temp, rel), walSize: sizes.get(rel + '-wal'), shmSize: sizes.get(rel + '-shm') });
      }
      const readable = candidates.length ? await checkDatabases(candidates) : [];
      const ready = candidates.filter((_, i) => readable[i]);
      result.torn += groups.size - ready.length;
      return ready;
    },
    publish(ready, result) {
      for (const { rel, members } of ready) {
        install(dir, temp, rel, sizes);
        result.files += members.length;
        result.bytes += members.reduce((total, member) => total + sizes.get(member), 0);
      }
    },
    async close() {
      if (temp && !present(path.join(temp, JOURNAL))) await fsp.rm(temp, { recursive: true, force: true });
    },
  };
}

function extraFiles(entry, base) {
  const dir = inside(base, entry.dir);
  if (!present(dir)?.isDirectory()) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(file => file.isFile() && isDatabase(entry.dir + '/' + file.name) && mainFile(file.name) === file.name)
    .map(file => path.join(dir, file.name));
}

module.exports = { MAX_FILE, PLAIN, SQLITE, isPlain, isDatabase, backfill, command, sourceProof, staging, recover, pending, extraFiles };
