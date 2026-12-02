'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importKimi } = require('../desktop/importers/kimi.cjs');

// Every fixture below is synthetic.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-kimi-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

function write(file, lines) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line)) + '\n').join(''));
}

async function run(options) {
  const rows = [];
  const state = options.state || {};
  const summary = await importKimi({
    env: {}, platform: 'darwin', extra: [], ...options, state,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { summary, rows, state };
}

const request = (time) => ({ type: 'llm.request', provider: 'fixture', model: 'kimi-k2.6', modelAlias: 'kimi-code/kimi-for-coding', turnStep: '1.1', time });
const usage = (time, scope, tokens) => ({ type: 'usage.record', model: 'kimi-code/kimi-for-coding', usage: tokens, usageScope: scope, time });
const tokens = { inputOther: 100, output: 40, inputCacheRead: 25, inputCacheCreation: 10 };

function codeSession(base, session) {
  const dir = join(base, 'sessions', 'wd_harbor_0123456789ab', session);
  write(join(dir, 'state.json'), [{ workDir: '/fixture/projects/harbor' }]);
  write(join(dir, 'agents', 'main', 'wire.jsonl'), [
    { type: 'turn.prompt', input: [{ type: 'text', text: 'hi' }], time: 1796000000000 },
    request(1796000000100),
    usage(1796000000200, 'turn', tokens),
    // A call outside a turn, such as a compaction summary. Kimi Code 1.5.1 records it once, with its own usage.
    usage(1796000000300, 'session', { inputOther: 700, output: 60, inputCacheRead: 0, inputCacheCreation: 0 }),
    'not json',
  ]);
  write(join(dir, 'agents', 'sub-1', 'wire.jsonl'), [request(1796000001000), usage(1796000001100, 'turn', { inputOther: 5, output: 3, inputCacheRead: 0, inputCacheCreation: 0 })]);
}

function cliSession(share) {
  const hash = crypto.createHash('md5').update('/fixture/projects/legacy', 'utf8').digest('hex');
  write(join(share, 'kimi.json'), [{ work_dirs: [{ path: '/fixture/projects/legacy', kaos: 'local' }] }]);
  const dir = join(share, 'sessions', hash, 'cli-session');
  // Python writes a space after each colon.
  write(join(dir, 'wire.jsonl'), [
    '{"type": "metadata", "protocol_version": "1.1"}',
    '{"timestamp": 1796000002.5, "message": {"type": "TurnBegin", "payload": {"user_input": "hi"}}}',
    '{"timestamp": 1796000003.5, "message": {"type": "StatusUpdate", "payload": {"message_id": "m1", "token_usage": {"input_other": 200, "input_cache_read": 50, "input_cache_creation": 0, "output": 70}}}}',
    '{"timestamp": 1796000004.5, "message": {"type": "StatusUpdate", "payload": {"context_usage": 0.2, "token_usage": {"input_other": 0, "output": 0}}}}',
  ]);
  write(join(dir, 'subagents', 'agent-1', 'wire.jsonl'), [
    { timestamp: 1796000005, message: { type: 'StatusUpdate', payload: { message_id: 'm2', token_usage: { input_other: 9, input_cache_read: 1, input_cache_creation: 2, output: 4 } } } },
  ]);
}

test('Kimi Code and Kimi CLI wires map per call usage at the macOS paths', async (t) => {
  const home = tempHome(t);
  codeSession(join(home, '.kimi-code'), 'session_abc');
  codeSession(join(home, 'Library', 'Application Support', 'kimi-desktop', 'daimon-share', 'daimon', 'runtime', 'kimi-code', 'home'), 'conv-1');
  cliSession(join(home, '.kimi'));
  const first = await run({ home });
  const { rows } = first;
  assert.equal(first.summary.found, true);
  assert.equal(rows.length, 8);
  assert.equal(new Set(rows.map((row) => row.extId)).size, 8);
  assert.equal(first.summary.skipped, 2);

  const main = rows.find((row) => row.session === 'abc' && row.agent === 'main');
  assert.equal(main.client, 'Kimi Code');
  assert.equal(main.model, 'kimi-k2.6');
  assert.equal(main.project, 'harbor');
  assert.equal(main.at, new Date(1796000000200).toISOString());
  assert.equal(main.via, null);
  // input is the whole prompt: inputOther plus cache reads and writes.
  assert.deepEqual([main.input, main.cached, main.cacheWrite, main.output], [135, 25, 10, 40]);
  // The call outside the turn counts too, under its own id so the turn call keeps the id it always had.
  const mains = rows.filter((row) => row.session === 'abc' && row.agent === 'main');
  assert.deepEqual(mains.map((row) => [row.extId, row.input, row.output]), [['kimi:code:abc:main:1', 135, 40], ['kimi:code:abc:main:s1', 700, 60]]);
  assert.equal(rows.filter((row) => row.client === 'Kimi Code' && row.agent === 'subagent').length, 2);
  assert.equal(rows.find((row) => row.session === 'conv-1' && row.agent === 'main').via, 'desktop');

  const cli = rows.filter((row) => row.client === 'Kimi CLI');
  assert.equal(cli.length, 2);
  const legacy = cli.find((row) => row.agent === 'main');
  assert.equal(legacy.session, 'cli-session');
  assert.equal(legacy.model, 'kimi-for-coding');
  assert.equal(legacy.project, 'legacy');
  assert.equal(legacy.at, new Date(1796000003500).toISOString());
  assert.deepEqual([legacy.input, legacy.cached, legacy.cacheWrite, legacy.output], [250, 50, 0, 70]);
  assert.equal(cli.find((row) => row.agent === 'subagent').session, 'cli-session');

  const again = await run({ home, state: first.state });
  assert.equal(again.rows.length, 0);
});

test('Kimi honours KIMI_CODE_HOME, KIMI_SHARE_DIR and KIMI_MODEL_NAME and skips the macOS app off macOS', async (t) => {
  const home = tempHome(t);
  codeSession(join(home, 'custom-code'), 'session_env');
  codeSession(join(home, 'Library', 'Application Support', 'kimi-desktop', 'daimon-share', 'daimon', 'runtime', 'kimi-code', 'home'), 'conv-1');
  cliSession(join(home, 'custom-share'));
  const env = { KIMI_CODE_HOME: join(home, 'custom-code'), KIMI_SHARE_DIR: join(home, 'custom-share'), KIMI_MODEL_NAME: 'kimi-k2-turbo' };
  const { rows } = await run({ home, env, platform: 'linux' });
  assert.equal(rows.length, 5);
  assert.equal(rows.filter((row) => row.session === 'env').length, 3);
  assert.ok(rows.filter((row) => row.client === 'Kimi CLI').every((row) => row.model === 'kimi-k2-turbo'));
});

// What 2.0.1 left behind: the turn call under its id, and a read position at the end of the wire under the old key.
test('an upgrade reads a Kimi Code wire once more and adds only the call outside the turn', async (t) => {
  const { openLedger } = require('../desktop/ledger.cjs');
  const { DatabaseSync } = require('node:sqlite');
  const home = tempHome(t);
  codeSession(join(home, '.kimi-code'), 'session_abc');
  const wire = join(home, '.kimi-code', 'sessions', 'wd_harbor_0123456789ab', 'session_abc', 'agents', 'main', 'wire.jsonl');
  const stat = fs.statSync(wire, { bigint: true });
  const ledgerFile = join(home, 'ledger.sqlite');
  const ledger = openLedger(ledgerFile);
  ledger.commitImport({
    rows: [{ source: 'kimi', extId: 'kimi:code:abc:main:1', at: new Date(1796000000200).toISOString(), provider: 'moonshot', model: 'kimi-k2.6',
      client: 'Kimi Code', session: 'abc', endpoint: 'kimi', status: 200, input: 135, cached: 25, cacheWrite: 10, output: 40 }],
    states: { [`kimi:${wire}`]: { size: Number(stat.size), mtimeMs: fs.statSync(wire).mtimeMs, offset: Number(stat.size),
      ctx: { n: 1, model: 'kimi-k2.6', aliases: {} }, identity: `${stat.dev}:${stat.ino}` } },
  });
  const state = ledger.getStates();
  const summary = await importKimi({ home, env: {}, platform: 'linux', extra: [], state, commit: async (batch) => { ledger.commitImport(batch); } });
  const db = new DatabaseSync(ledgerFile);
  const calls = db.prepare("SELECT ext_id, input FROM calls WHERE session = 'abc' AND ext_id LIKE '%:main:%' ORDER BY ext_id").all().map((row) => [row.ext_id, row.input]);
  db.close();
  assert.deepEqual(calls, [['kimi:code:abc:main:1', 135], ['kimi:code:abc:main:s1', 700]]);
  ledger.pruneStates(['kimi:'], summary.keys);
  assert.ok(Object.keys(ledger.getStates()).every((key) => key.startsWith('kimi:2:')));
  ledger.close();
});
