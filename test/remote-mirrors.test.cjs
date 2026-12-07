'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const remote = require('../desktop/remote.cjs');
const { MAX_FILE } = require('../desktop/remote-mirrors.cjs');
const { createImporter } = require('../desktop/importers/index.cjs');

const T = 1796000000000;
const AT = new Date(T).toISOString();
const homeOf = (base, rel) => path.join(base, ...rel.split('/'));
const GOOSE = '.local/share/goose/sessions/sessions.db';
const SQLITE = '.local/share/opencode/opencode-test.db';
const POSIX = { skip: process.platform === 'win32' };

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
}

function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'uh-mirrors-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, 'home');
  const local = path.join(base, 'local');
  const remoteDir = path.join(base, 'remote');
  const host = 'fixture@local';
  const server = { id: remote.hostId(host), host };
  const dir = path.join(remoteDir, server.id);
  const ssh = path.join(base, 'ssh');
  fs.mkdirSync(home);
  fs.mkdirSync(local);
  write(ssh, '#!/bin/sh\nfor last; do :; done\ncd "$(dirname "$0")/home" || exit 255\nexport HOME="$PWD" PATH="$PWD/../bin:$PATH"\nexec sh -c "$last"\n');
  fs.chmodSync(ssh, 0o700);
  const source = rel => homeOf(home, rel);
  const mirror = rel => homeOf(dir, rel);
  const sync = options => remote.sync({ host, dir, ssh, ...options });
  const roots = () => remote.extraRoots(remoteDir, [server]);
  const read = async (state = {}) => {
    const rows = [];
    await createImporter({ home: local, env: {}, platform: 'linux', state, extraRoots: roots(),
      commit: batch => { rows.push(...batch.rows); Object.assign(state, batch.states); } }).runOnce();
    return rows;
  };
  return { base, dir, source, mirror, sync, read, roots };
}

function database(file, sql) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(sql);
  return db;
}

const goose = file => database(file, `
  PRAGMA journal_mode=WAL;
  CREATE TABLE sessions (id TEXT PRIMARY KEY, created_at TEXT, updated_at TEXT, accumulated_input_tokens INT, accumulated_output_tokens INT);
  INSERT INTO sessions VALUES ('goose-test', '${AT}', '${AT}', 20, 5);
`);

const request = { ts: T, type: 'say', say: 'api_req_started',
  text: JSON.stringify({ tokensIn: 20, tokensOut: 5, cost: 0.2 }), modelInfo: { modelId: 'fixture-model' } };
const msg = { role: 'assistant', modelID: 'fixture-model', providerID: 'fixture-provider', cost: 0.2,
  time: { created: T, completed: T + 1 }, tokens: { input: 20, output: 5 } };

function plainFixtures(source) {
  for (const [server, extension] of [
    ['.vscode-server', 'saoudrizwan.claude-dev'],
    ['.vscode-server-insiders', 'rooveterinaryinc.roo-cline'],
    ['.vscode-server', 'kilocode.kilo-code'],
  ]) {
    write(source(server + '/data/User/globalStorage/' + extension + '/tasks/fixture/ui_messages.json'), [request]);
  }
  write(source('.config/IBM Bob/User/globalStorage/ibm.bob-code/tasks/fixture/ui_messages.json'), [request]);
  write(source('.config/manicode-dev/projects/fixture/chats/fixture/chat-messages.json'), [
    { id: 'test', variant: 'ai', credits: 20, timestamp: AT, content: 'test-answer' },
  ]);
  write(source('.vibe/logs/session/fixture/meta.json'), { start_time: AT,
    stats: { session_prompt_tokens: 20, session_completion_tokens: 5, session_cost: 0.2 } });
  const turn = require('./fixtures/mistral-vibe-unified.json').turn1;
  const vibeBase = '.vibe/logs/session/unified/' + turn.CURRENT.session_id + '/';
  for (const [name, value] of Object.entries(turn)) {
    write(source(vibeBase + name), name.endsWith('.jsonl') ? value.map(line => JSON.stringify(line)).join('\n') + '\n' : value);
  }
  write(source('.jcode/sessions/session_fixture.json'), { id: 'session_fixture', messages: [
    { id: 'u', role: 'user', timestamp: AT, content: 'test-prompt' },
    { id: 'a', role: 'assistant', timestamp: AT, token_usage: { input_tokens: 20, output_tokens: 5 } },
  ] });
  write(source('.fx/sessions/fixture/usage-v2.json'), { session_id: 'fixture',
    snapshot: { input_tokens: 20, output_tokens: 5, total_cost: 0.2 } });
  write(source('.local/share/muse/sessions/2026/11/29/fixture/session.jsonl'), JSON.stringify({
    schema_version: 1, stream: { kind: 'session', id: 'muse-test' }, sequence: 1, recorded_at: T * 1000,
    record_type: 'event', payload_type: 'runtime.session', payload_schema_version: 1,
    payload: { kind: 'run', event: { kind: 'model_completed', model: 'fixture-model', usage: { input_tokens: 20, output_tokens: 5 } } },
  }) + '\n');
}

function sqliteFixtures(source) {
  const messages = 'CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_updated INT, data TEXT);';
  for (const [file, name] of [[SQLITE, 'oc'], ['.local/share/kilo/kilo-dev.db', 'kilo'], ['.local/share/mimocode/mimocode-dev.db', 'mimo']]) {
    const db = database(source(file), messages);
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(name, name, 1, JSON.stringify(msg));
    db.close();
  }
  const live = goose(source(GOOSE));
  database(source('.hermes/profiles/alt/state.db'), `
    CREATE TABLE sessions (id TEXT PRIMARY KEY, started_at INT, input_tokens INT, output_tokens INT, actual_cost_usd REAL);
    INSERT INTO sessions VALUES ('hermes-test', ${T / 1000}, 20, 5, 0.2);
  `).close();
  const claw = database(source('.openclaw/agents/main/agent/openclaw-agent.sqlite'),
    'CREATE TABLE transcript_events (session_id TEXT, seq INT, event_json TEXT, created_at INT);');
  claw.prepare('INSERT INTO transcript_events VALUES (?, ?, ?, ?)').run('claw', 1, JSON.stringify({
    type: 'message', id: 'claw-test', timestamp: AT,
    message: { role: 'assistant', model: 'fixture-model', provider: 'anthropic', usage: { input: 20, output: 5, cost: { total: 0.2 } } },
  }), T);
  claw.close();
  database(source('.copilot/session-store.db'), `
    CREATE TABLE assistant_usage_events (id INT, session_id TEXT, created_at INT, input_tokens INT, output_tokens INT, total_nano_aiu INT);
    INSERT INTO assistant_usage_events VALUES (1, 'copilot-test', ${T}, 20, 5, 20000000000);
  `).close();
  const forge = database(source('forge/.forge.db'),
    'CREATE TABLE conversations (conversation_id TEXT PRIMARY KEY, context TEXT, created_at TEXT, updated_at TEXT);');
  forge.prepare('INSERT INTO conversations VALUES (?, ?, ?, ?)').run('forge-test', JSON.stringify({ messages: [
    { message: { text: { role: 'Assistant', model: 'fixture-model' } }, usage: { prompt_tokens: { actual: 20 }, completion_tokens: { actual: 5 } } },
  ] }), AT, AT);
  forge.close();
  const devin = database(source('.local/share/devin/cli/sessions.db'),
    'CREATE TABLE message_nodes (row_id INTEGER PRIMARY KEY, session_id TEXT, chat_message TEXT, created_at INT);');
  devin.prepare('INSERT INTO message_nodes VALUES (?, ?, ?, ?)').run(1, 'devin', JSON.stringify({
    role: 'assistant', content: 'test-answer', metadata: { request_id: 'devin-test', generation_model: 'fixture-model',
      metrics: { input_tokens: 20, output_tokens: 5 } },
  }), T);
  devin.close();
  database(source('.zcode/cli/db/db.sqlite'), `
    CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT);
    CREATE TABLE model_usage (id TEXT, session_id TEXT, model_id TEXT, input_tokens INT, output_tokens INT,
      reasoning_tokens INT, started_at INT, completed_at INT);
    INSERT INTO model_usage VALUES ('zcode-test', 'zcode', 'fixture-model', 20, 5, 0, ${T}, ${T + 1});
  `).close();
  return live;
}

test('fake SSH sends every new tool to its source importer with the server label', POSIX, async t => {
  const { dir, source, mirror, sync, read } = setup(t);
  plainFixtures(source);
  const live = sqliteFixtures(source);
  try {
    const decoys = ['.fx/sessions/fixture/session.json', '.fx/sessions/auth/usage-v2.json',
      '.hermes/profiles/oauth/state.db', '.local/share/opencode/opencode-token.db',
      '.local/share/opencode/storage/message/session/msg.json', '.clawdbot/agents/main/agent/openclaw-agent.sqlite',
      '.local/share/kilo/kilo-fake.channel.db', '.local/share/mimocode/mimocode-.db',
      '.config/manicode-dev/projects/fixture/chats/fixture/api-key.json', '.crush/crush.db'];
    for (const decoy of decoys) {
      write(source(decoy), 'login file decoy');
      assert.equal(remote.allowed(decoy), null, decoy);
    }
    const result = await sync();
    assert.equal(result.torn, 0);
    assert.equal(result.oversized, 0);
    for (const decoy of decoys) assert.ok(!fs.existsSync(mirror(decoy)), decoy);
    assert.ok(fs.existsSync(mirror(GOOSE + '-wal')));
    assert.ok(fs.existsSync(mirror(GOOSE + '-shm')));
    const rows = await read();
    assert.deepEqual(rows.map(row => row.source).sort(), [
      'cline', 'cline', 'cline', 'codebuff', 'copilot', 'devin-cli', 'forge', 'fx', 'goose', 'hermes', 'ibm-bob', 'jcode',
      'kilo-cli', 'mimo-code', 'mistral-vibe', 'mistral-vibe', 'muse-code', 'openclaw', 'opencode', 'zcode',
    ].sort());
    assert.deepEqual(rows.filter(row => row.source === 'cline').map(row => row.client).sort(), ['Cline', 'Kilo Code', 'Roo Code']);
    assert.ok(rows.every(row => row.account === 'fixture@local'));
    const bySource = Object.fromEntries(rows.map(row => [row.source, row]));
    assert.deepEqual([bySource.opencode.input, bySource.opencode.output, bySource.opencode.knownCost], [20, 5, 0.2]);
    assert.deepEqual([bySource.fx.input, bySource.fx.output, bySource.fx.knownCost], [20, 5, 0.2]);
    assert.ok(!JSON.stringify(rows).includes('test-prompt') && !JSON.stringify(rows).includes('test-answer'));
    assert.ok(!fs.readdirSync(dir).some(name => name.startsWith('.incoming-')));
  } finally {
    live.close();
  }
});

test('a torn database copy retains earlier rows, then a WAL-only write imports on retry', POSIX, async t => {
  const { source, mirror, sync, read } = setup(t);
  const live = goose(source(GOOSE));
  const state = {};
  try {
    assert.equal((await sync()).files, 3);
    const since = Date.now();
    assert.deepEqual((await read(state)).map(row => row.input), [20]);
    const older = Date.now() - 3600000;
    fs.utimesSync(source(GOOSE), older / 1000, older / 1000);
    live.exec(`UPDATE sessions SET accumulated_input_tokens = 30, accumulated_output_tokens = 7 WHERE id = 'goose-test'`);
    const healthy = fs.readFileSync(source(GOOSE + '-wal'));
    const previous = fs.readFileSync(mirror(GOOSE + '-wal'));
    const frameSize = healthy.readUInt32BE(8) + 24;
    fs.truncateSync(source(GOOSE + '-wal'), healthy.length - frameSize);
    const torn = await sync({ since });
    assert.equal(torn.torn, 1);
    assert.match(remote.skipNote(torn), /database copy.*next sync will retry/);
    assert.deepEqual(fs.readFileSync(mirror(GOOSE + '-wal')), previous);
    assert.deepEqual(await read(state), []);
    fs.writeFileSync(source(GOOSE + '-wal'), healthy);
    const next = await sync({ since });
    assert.equal(next.files, 3);
    assert.equal(remote.skipNote(next), null);
    assert.deepEqual((await read(state)).map(row => [row.input, row.output]), [[10, 2]]);
  } finally {
    live.close();
  }
});

test('an upgraded mirror backfills old files for new roots and retries an older torn sibling', POSIX, async t => {
  const { source, mirror, sync, read } = setup(t);
  const previous = Date.now() - 60_000;
  const legacy = '.codex/sessions/legacy.jsonl';
  const torn = '.local/share/opencode/opencode-other.db';
  const fx = '.fx/sessions/old/usage-v2.json';
  const age = rel => fs.utimesSync(source(rel), previous / 1000 - 3600, previous / 1000 - 3600);
  write(source(legacy), '{}\n');
  await sync();
  write(source(fx), { session_id: 'fx-old', snapshot: { input_tokens: 12, output_tokens: 2 } });
  const opencode = (rel, id) => {
    const db = database(source(rel), 'CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_updated INT, data TEXT);');
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(id, id, 1, JSON.stringify(msg));
    db.close();
    age(rel);
  };
  opencode(SQLITE, 'old');
  write(source(torn), 'corrupt database');
  for (const rel of [legacy, fx, torn]) age(rel);
  const initial = await sync({ since: previous });
  assert.deepEqual([initial.files, initial.torn], [2, 1]);
  assert.ok(fs.existsSync(mirror(fx)));
  assert.ok(fs.existsSync(mirror(SQLITE)));
  assert.ok(!fs.existsSync(mirror(torn)));
  fs.truncateSync(source(torn), 0);
  opencode(torn, 'repaired');
  assert.equal((await sync({ since: previous })).torn, 0);
  assert.ok(fs.existsSync(mirror(torn)));
  assert.equal((await read()).filter(row => row.source === 'opencode').length, 2);
});

test('a database that changed after the tar read is skipped even when the archive itself is readable', POSIX, async t => {
  const { base, source, mirror, sync } = setup(t);
  const live = goose(source(GOOSE));
  const tar = path.join(base, 'bin', 'tar');
  try {
    await sync();
    const previous = fs.readFileSync(mirror(GOOSE + '-wal'));
    write(tar, "#!/bin/sh\n/usr/bin/tar \"$@\" && printf changed >> " + GOOSE + "-wal\n");
    fs.chmodSync(tar, 0o700);
    const result = await sync();
    assert.equal(result.torn, 1);
    assert.equal(result.files, 0);
    assert.deepEqual(fs.readFileSync(mirror(GOOSE + '-wal')), previous);
  } finally {
    live.close();
  }
});

test('an interrupted replacement restores the previous group before import', POSIX, async t => {
  const { dir, source, mirror, sync, roots, read } = setup(t);
  const live = goose(source(GOOSE));
  try {
    await sync();
    const temp = path.join(dir, '.incoming-restart');
    fs.mkdirSync(temp);
    write(path.join(temp, 'publishing.json'), { rel: GOOSE, old: ['', '-wal', '-shm'] });
    fs.renameSync(mirror(GOOSE), path.join(temp, 'previous'));
    write(mirror(GOOSE), 'interrupted copy');
    assert.deepEqual(roots(), []);
    remote.recover(dir);
    assert.ok(!fs.existsSync(temp));
    assert.deepEqual((await read()).map(row => row.input), [20]);
  } finally {
    live.close();
  }
});

test('the 200 MB cap skips an oversized database companion and keeps smaller files', POSIX, async t => {
  const { base, source, mirror, sync } = setup(t);
  const live = goose(source(GOOSE));
  try {
    write(source('.fx/sessions/fixture/usage-v2.json'), {});
    write(source('.fx/sessions/huge/usage-v2.json'), {});
    fs.truncateSync(source('.fx/sessions/huge/usage-v2.json'), MAX_FILE + 1);
    fs.truncateSync(source(GOOSE + '-wal'), MAX_FILE + 1);
    const result = await sync();
    assert.equal(MAX_FILE, 200_000_000);
    assert.equal(result.oversized, 2);
    assert.equal(result.files, 1);
    assert.match(remote.skipNote(result), /2 files larger than 200 MB/);
    assert.ok(!fs.existsSync(mirror(GOOSE)));
    assert.ok(!fs.existsSync(mirror(GOOSE + '-wal')));
    assert.ok(!fs.existsSync(mirror(GOOSE + '-shm')));
    assert.ok(!fs.existsSync(mirror('.fx/sessions/huge/usage-v2.json')));
    // Observe tar's requested names without writing a 200 MB fixture or buffering it in the test process.
    const exact = '.fx/sessions/exact/usage-v2.json';
    write(source(exact), '{}');
    fs.truncateSync(source(exact), MAX_FILE);
    const tar = path.join(base, 'bin', 'tar');
    write(tar, '#!/bin/sh\ncat > ../selected\nexec /usr/bin/tar "$@" </dev/null\n');
    fs.chmodSync(tar, 0o700);
    await sync();
    const selected = fs.readFileSync(path.join(base, 'selected'), 'utf8').split('\0');
    assert.ok(selected.includes(exact));
    assert.ok(!selected.includes('.fx/sessions/huge/usage-v2.json'));
    assert.ok(!selected.includes(GOOSE));
  } finally {
    live.close();
  }
});
