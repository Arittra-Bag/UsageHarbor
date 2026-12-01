'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importIbmBob } = require('../desktop/importers/ibm-bob.cjs');

// Synthetic Cline-format task files.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-bob-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

function writeTask(dir, task, messages, history) {
  fs.mkdirSync(join(dir, task), { recursive: true });
  fs.writeFileSync(join(dir, task, 'ui_messages.json'), JSON.stringify(messages));
  if (history) fs.writeFileSync(join(dir, task, 'api_conversation_history.json'), JSON.stringify(history));
}

const request = (ts, fields) => ({ type: 'say', say: 'api_req_started', ts, text: JSON.stringify(fields) });

async function run(home, platform, env = {}, state = {}) {
  const rows = [];
  const summary = await importIbmBob({
    home, env, platform, state,
    commit: async (batch) => { rows.push(...batch.rows); Object.assign(state, batch.states); },
  });
  return { summary, rows, state };
}

test('IBM Bob tasks map api_req_started entries and are not read twice', async (t) => {
  const home = tempHome(t);
  const tasks = join(home, 'Library', 'Application Support', 'IBM Bob', 'User', 'globalStorage', 'ibm.bob-code', 'tasks');
  writeTask(tasks, 'task-a', [
    { type: 'say', say: 'text', ts: 1764500000000, text: 'hi' },
    request(1764500001000, { tokensIn: 250, tokensOut: 125, cacheReads: 60, cacheWrites: 30, cost: 0.08 }),
    request(1764500002000, { apiProtocol: 'anthropic' }),
    request(1764500003000, { tokensIn: 10, tokensOut: 5 }),
  ], [{ role: 'user', content: [{ type: 'text', text: '<environment_details><model>fixture-bob</model></environment_details>' }] }]);
  const first = await run(home, 'darwin');
  assert.equal(first.summary.found, true);
  assert.equal(first.rows.length, 2);
  const [row] = first.rows;
  assert.deepEqual(
    [row.extId, row.session, row.model, row.client, row.at, row.input, row.cached, row.cacheWrite, row.output, row.knownCost],
    ['ibm-bob:task-a:1764500001000', 'task-a', 'fixture-bob', 'IBM Bob', '2025-11-30T10:53:21.000Z', 340, 60, 30, 125, 0.08],
  );
  assert.equal(new Set(first.rows.map((r) => r.extId)).size, 2);
  assert.equal((await run(home, 'darwin', {}, first.state)).rows.length, 0);
});

test('IBM Bob on Linux reads the Bob-IDE folder under XDG_CONFIG_HOME', async (t) => {
  const home = tempHome(t);
  const config = join(home, 'cfg');
  writeTask(join(config, 'Bob-IDE', 'User', 'globalStorage', 'ibm.bob-code', 'tasks'), 'task-b', [
    { ...request(1764500001000, { tokensIn: 7, tokensOut: 3 }), modelInfo: { modelId: 'fixture-model', providerId: 'fixture-provider' } },
  ]);
  const { rows } = await run(home, 'linux', { XDG_CONFIG_HOME: config });
  assert.deepEqual(rows.map((r) => [r.model, r.provider, r.input, r.output]), [['fixture-model', 'fixture-provider', 7, 3]]);
});
