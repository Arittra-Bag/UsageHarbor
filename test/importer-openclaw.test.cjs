'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { importOpenClaw } = require('../desktop/importers/openclaw.cjs');

// Every fixture below is synthetic.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-openclaw-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

function write(file, lines) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, lines.map((line) => JSON.stringify(line) + '\n').join(''));
}

async function run(home, state = {}, extra = {}) {
  const rows = [];
  const summary = await importOpenClaw({
    home, env: {}, platform: process.platform, state, ...extra,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { summary, rows, state };
}

const usage = { input: 100, output: 40, cacheRead: 1000, cacheWrite: 200, reasoningTokens: 10, totalTokens: 1340, cost: { total: 0.25 } };
const reply = (id, timestamp, fields = {}) => ({
  type: 'message', id, timestamp: '2026-11-01T00:00:00.000Z',
  message: { role: 'assistant', provider: 'anthropic', model: 'fixture-sonnet', usage, timestamp, ...fields },
});

test('OpenClaw reads the agent store, prefers it over legacy JSONL, and resumes per session', async (t) => {
  const home = tempHome(t);
  const dir = join(home, '.openclaw', 'agents', 'main', 'agent');
  fs.mkdirSync(dir, { recursive: true });
  const file = join(dir, 'openclaw-agent.sqlite');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE transcript_events (session_id TEXT NOT NULL, seq INTEGER NOT NULL, event_json TEXT,
    event_zstd BLOB, created_at INTEGER NOT NULL, PRIMARY KEY (session_id, seq))`);
  const insert = db.prepare('INSERT INTO transcript_events (session_id, seq, event_json, event_zstd, created_at) VALUES (?, ?, ?, ?, ?)');
  const events = [
    { type: 'session', id: 'ses-a' },
    { type: 'model_change', provider: 'openai', modelId: 'fixture-gpt' },
    { type: 'message', id: 'u1', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } },
    reply('e1', 1796000000000, { provider: undefined, model: undefined }),
    reply('e2', 1796000001000, { provider: 'openclaw', model: 'delivery-mirror' }),
  ];
  events.forEach((event, seq) => insert.run('ses-a', seq, JSON.stringify(event), null, 1796000000000));
  // A compressed row with no timestamps of its own falls back to created_at.
  const packed = zlib.zstdCompressSync(Buffer.from(JSON.stringify({ type: 'message', id: 'e3', message: { role: 'assistant', model: 'fixture-opus', usage } })));
  insert.run('ses-a', 5, null, packed, 1796000002000);
  db.close();
  // The same session left behind as legacy JSONL is skipped, and an older root still counts.
  write(join(home, '.openclaw', 'agents', 'main', 'sessions', 'ses-a.jsonl'), [reply('dup', 1796000000000)]);
  write(join(home, '.clawdbot', 'agents', 'work', 'sessions', 'ses-old.jsonl'), [
    { type: 'session', id: 'ses-old' },
    reply('j1', 1795000000000),
    reply(undefined, 1795000001000, { usage: { input: 5, output: 1 } }),
  ]);
  write(join(home, '.openclaw', 'agents', 'main', 'agent', 'codex-home', 'sessions', 'rollout-x.jsonl'), [reply('codex', 1796000000000)]);

  const first = await run(home);
  assert.equal(first.summary.found, true);
  assert.equal(first.summary.error, null);
  assert.deepEqual(first.rows.map((row) => row.extId), [
    'openclaw:e1:1796000000000:100:40', 'openclaw:e3::100:40', 'openclaw:j1:1795000000000:100:40', 'openclaw:ses-old:#2',
  ]);
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, first.rows.length);
  const [e1, e3, j1, bare] = first.rows;
  assert.deepEqual({ ...e1 }, {
    source: 'openclaw', extId: 'openclaw:e1:1796000000000:100:40', at: new Date(1796000000000).toISOString(), provider: 'openai',
    model: 'fixture-gpt', client: 'OpenClaw', project: null, branch: null, session: 'ses-a', endpoint: 'openclaw', status: 200,
    milliseconds: null, input: 1300, cached: 1000, cacheWrite: 200, cacheWrite1h: 0, output: 40, reasoning: 10, speed: null, geo: null,
    keyHint: null, knownCost: 0.25, agent: null, account: null,
  });
  assert.deepEqual([e3.model, e3.provider, e3.at], ['fixture-opus', 'openai', new Date(1796000002000).toISOString()]);
  assert.deepEqual([j1.session, j1.model, j1.provider], ['ses-old', 'fixture-sonnet', 'anthropic']);
  assert.deepEqual([bare.input, bare.cached, bare.output, bare.knownCost], [5, 0, 1, null]);

  const quiet = await run(home, first.state);
  assert.equal(quiet.rows.length, 0);

  const writer = new DatabaseSync(file);
  writer.prepare('INSERT INTO transcript_events (session_id, seq, event_json, created_at) VALUES (?, ?, ?, ?)')
    .run('ses-a', 6, JSON.stringify(reply('e4', 1796000003000, { model: undefined, provider: undefined })), 1796000003000);
  writer.close();
  const later = await run(home, quiet.state, { only: [file] });
  assert.deepEqual(later.rows.map((row) => [row.extId, row.model]), [['openclaw:e4:1796000003000:100:40', 'fixture-opus']]);
});
