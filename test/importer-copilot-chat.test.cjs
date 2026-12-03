'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importCopilotChat } = require('../desktop/importers/copilot-chat.cjs');

// Every fixture below is synthetic.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-copilot-chat-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

function write(file, lines) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line)) + '\n').join(''));
}

async function run(home, state = {}, options = {}) {
  const rows = [];
  const summary = await importCopilotChat({
    home, env: {}, platform: 'darwin', state, extra: [], ...options,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { summary, rows, state };
}

const done = { value: 1, completedAt: 1796205700000 };
const request = (requestId, fields = {}) => ({
  requestId, timestamp: 1796205600000, modelId: 'copilot/auto', modelState: done, response: [{ value: 'text' }], ...fields,
});

test('Copilot Chat journal is replayed, holds a pending request and adds it once it completes', async (t) => {
  const home = tempHome(t);
  const storage = join(home, 'Library', 'Application Support', 'Code', 'User', 'workspaceStorage', 'hash1');
  const file = join(storage, 'chatSessions', 'session-a.jsonl');
  fs.mkdirSync(storage, { recursive: true });
  fs.writeFileSync(join(storage, 'workspace.json'), JSON.stringify({ folder: 'file:///fixture/projects/my%20harbor' }));
  write(file, [
    { kind: 0, v: { version: 3, creationDate: 1796205500000, sessionId: 'session-a', requests: [
      request('r1', {
        elapsedMs: 4200, copilotCredits: 96.5,
        modelTotals: [{ model: 'fixture-sonnet', inputTokens: 250000, cachedTokens: 220000, outputTokens: 4300 }],
        result: { metadata: { promptTokens: 9, outputTokens: 9, toolCallRounds: [{ thinking: { tokens: 40 } }, { thinking: { tokens: 2 } }] } },
      }),
      request('gone'), request('gone-too', { promptTokens: 5, completionTokens: 5 }),
    ] } },
    // Cutting the list at 1 removes both later requests before the pending one is pushed.
    { kind: 2, k: ['requests'], i: 1, v: [request('r2', { modelState: { value: 0 }, promptTokens: 700 })] },
    { kind: 1, k: ['__proto__', 'polluted'], v: true },
    { kind: 1, k: ['requests', 1, 'completionTokens'], v: 55 },
    // Response lines are dropped unparsed. This one would set the output to 1 if it were read.
    '{"kind":1,"k":["requests",1,"response"],"v":1,"k":["requests",1,"completionTokens"]}',
    { kind: 3, k: ['requests', 0, 'elapsedMs'] },
  ]);

  const first = await run(home);
  assert.equal(first.summary.found, true);
  assert.equal({}.polluted, undefined);
  assert.equal(first.rows.length, 1);
  assert.deepEqual(
    (({ source, extId, at, provider, model, client, project, session, milliseconds, input, cached, cacheWrite, output, reasoning, knownCost, via, seat, account }) =>
      ({ source, extId, at, provider, model, client, project, session, milliseconds, input, cached, cacheWrite, output, reasoning, knownCost, via, seat, account }))(first.rows[0]),
    {
      source: 'copilot-chat', extId: 'copilot-chat:session-a:r1', at: new Date(1796205600000).toISOString(), provider: 'copilot', model: 'fixture-sonnet',
      client: 'Copilot Chat', project: 'my harbor', session: 'session-a', milliseconds: null, input: 250000, cached: 220000, cacheWrite: 0, output: 4300,
      reasoning: 42, knownCost: 0.965, via: 'vscode', seat: null, account: null,
    },
  );

  fs.appendFileSync(file, [
    { kind: 1, k: ['requests', 1, 'result'], v: { metadata: { promptTokens: 900, outputTokens: 20, resolvedModel: 'fixture-gpt' } } },
    { kind: 1, k: ['requests', 1, 'modelState'], v: done },
  ].map((line) => JSON.stringify(line) + '\n').join(''));
  const second = await run(home, first.state);
  assert.deepEqual(second.rows.map((row) => [row.extId, row.model, row.input, row.cached, row.output, row.knownCost]),
    [['copilot-chat:session-a:r1', 'fixture-sonnet', 250000, 220000, 4300, 0.965], ['copilot-chat:session-a:r2', 'fixture-gpt', 900, 0, 55, null]]);

  const third = await run(home, second.state);
  assert.equal(third.rows.length, 0);
  assert.equal(third.summary.files, 1);
});

test('Copilot Chat reads Insiders, empty window, remote server and flat files, and counts a copied session once', async (t) => {
  const home = tempHome(t);
  const insiders = join(home, '.config', 'Code - Insiders', 'User');
  const session = (sessionId, requests) => ({ version: 3, creationDate: 1796205500000, sessionId, requests });
  // The journal and the flat file VS Code left behind hold the same request. The journal has the newer numbers.
  write(join(insiders, 'workspaceStorage', 'hash2', 'chatSessions', 'session-b.jsonl'), [{ kind: 0, v: session('session-b', [request('r1', { promptTokens: 100, completionTokens: 10 })]) }]);
  fs.writeFileSync(join(insiders, 'workspaceStorage', 'hash2', 'chatSessions', 'session-b.json'),
    JSON.stringify(session('session-b', [request('r1', { promptTokens: 1, completionTokens: 1 }), request('old', { modelState: undefined, modelId: 'copilot/fixture-4o', result: { metadata: { promptTokens: 30, outputTokens: 3 } } })])));
  write(join(insiders, 'globalStorage', 'emptyWindowChatSessions', 'session-c.jsonl'), [
    { kind: 0, v: session('session-c', []) },
    // The Claude SDK leaves cached tokens out of inputTokens, so they are added back to the whole prompt. This is checked per
    // model, so a larger Copilot engine model beside it does not hide model a's cache.
    { kind: 2, k: ['requests'], v: [request('r1', { modelTotals: [{ model: 'a', inputTokens: 10, cachedTokens: 90, outputTokens: 1 }, { model: 'b', inputTokens: 1000, cachedTokens: 500, outputTokens: 2 }] }), request('no-usage')] },
  ]);
  write(join(home, '.vscode-server', 'data', 'User', 'workspaceStorage', 'hash3', 'chatSessions', 'session-d.jsonl'), [{ kind: 0, v: session('session-d', [request('r1', { copilotCredits: 3.25 })]) }]);
  // A session the Copilot agent host also recorded is left to the Copilot CLI source.
  write(join(insiders, 'workspaceStorage', 'hash2', 'chatSessions', 'session-host.jsonl'), [{ kind: 0, v: session('session-host', [request('r1', { promptTokens: 100, completionTokens: 10 })]) }]);
  write(join(home, '.copilot', 'session-state', 'session-host', 'events.jsonl'), [{ type: 'session.start' }]);
  // Other JSON beside the sessions is not a session.
  fs.writeFileSync(join(insiders, 'workspaceStorage', 'hash2', 'workspace.json'), JSON.stringify({ workspace: 'file:///fixture/team.code-workspace' }));
  const added = join(home, 'backup', 'Code');
  write(join(added, 'User', 'workspaceStorage', 'hash4', 'chatSessions', 'session-e.jsonl'), [{ kind: 0, v: session('session-e', [request('r1', { promptTokens: 7, completionTokens: 1 })]) }]);

  const options = { platform: 'linux', extra: [{ source: 'copilot-chat', path: added, label: 'backup' }] };
  const first = await run(home, {}, options);
  const rows = Object.fromEntries(first.rows.map((row) => [row.extId, row]));
  assert.deepEqual(Object.keys(rows).sort(), [
    'copilot-chat:session-b:old', 'copilot-chat:session-b:r1', 'copilot-chat:session-c:r1', 'copilot-chat:session-d:r1', 'copilot-chat:session-e:r1',
  ]);
  assert.equal(first.rows.length, 5);
  assert.deepEqual([rows['copilot-chat:session-b:r1'].input, rows['copilot-chat:session-b:r1'].output, rows['copilot-chat:session-b:r1'].project], [100, 10, 'team']);
  assert.deepEqual([rows['copilot-chat:session-b:old'].input, rows['copilot-chat:session-b:old'].output, rows['copilot-chat:session-b:old'].model], [30, 3, 'fixture-4o']);
  assert.deepEqual([rows['copilot-chat:session-c:r1'].input, rows['copilot-chat:session-c:r1'].cached, rows['copilot-chat:session-c:r1'].output, rows['copilot-chat:session-c:r1'].model, rows['copilot-chat:session-c:r1'].project],
    [1100, 590, 3, 'auto', null]);
  assert.deepEqual([rows['copilot-chat:session-d:r1'].input, rows['copilot-chat:session-d:r1'].knownCost], [null, 0.0325]);
  assert.equal(rows['copilot-chat:session-e:r1'].account, 'backup');
  assert.equal(first.summary.rows, 5);
  assert.equal(first.summary.files, 6);

  const second = await run(home, first.state, options);
  assert.equal(second.rows.length, 0);
  // A quick run reads only the named file.
  const quick = await run(home, {}, { ...options, only: [join(home, '.vscode-server', 'data', 'User', 'workspaceStorage', 'hash3', 'chatSessions', 'session-d.jsonl')] });
  assert.deepEqual(quick.rows.map((row) => row.extId), ['copilot-chat:session-d:r1']);
});

test('Copilot Chat honours APPDATA on Windows', async (t) => {
  const home = tempHome(t);
  write(join(home, 'Roaming', 'Code', 'User', 'globalStorage', 'emptyWindowChatSessions', 'session-w.jsonl'),
    [{ kind: 0, v: { sessionId: 'session-w', requests: [request('r1', { promptTokens: 4, completionTokens: 2 })] } }]);
  const { rows } = await run(home, {}, { platform: 'win32', env: { APPDATA: join(home, 'Roaming') } });
  assert.deepEqual(rows.map((row) => [row.extId, row.input, row.output]), [['copilot-chat:session-w:r1', 4, 2]]);
});

test('Copilot Chat leaves a session to the Copilot CLI source when it is under COPILOT_HOME', async (t) => {
  const home = tempHome(t);
  write(join(home, 'Library', 'Application Support', 'Code', 'User', 'globalStorage', 'emptyWindowChatSessions', 'session-h.jsonl'),
    [{ kind: 0, v: { sessionId: 'session-h', requests: [request('r1', { promptTokens: 4, completionTokens: 2 })] } }]);
  write(join(home, 'moved', 'session-state', 'session-h', 'events.jsonl'), [{ type: 'session.start' }]);
  assert.equal((await run(home, {})).rows.length, 1);
  assert.equal((await run(home, {}, { env: { COPILOT_HOME: join(home, 'moved') } })).rows.length, 0);
});
