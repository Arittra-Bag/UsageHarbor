'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { importClaude } = require('../desktop/importers/claude.cjs');
const { seatHash } = require('../desktop/importers/jsonl.cjs');

// Every fixture below is synthetic.
function tempHome(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'harbor-claude-v2-'));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  return home;
}

const text = (lines) => lines.map((line) => JSON.stringify(line) + '\n').join('');

function write(file, lines) {
  fs.mkdirSync(join(file, '..'), { recursive: true });
  fs.writeFileSync(file, text(lines));
}

async function run(home, state = {}) {
  const rows = [];
  const summary = await importClaude({
    home, env: {}, platform: 'darwin', state,
    commit: async (batch) => {
      rows.push(...batch.rows);
      Object.assign(state, batch.states);
    },
  });
  return { summary, rows, state };
}

function call(id, line = {}) {
  return {
    parentUuid: 'fixture-parent', isSidechain: false,
    message: { model: 'fixture-model', id, type: 'message', role: 'assistant', content: [],
      usage: { input_tokens: 10, cache_creation_input_tokens: 30, cache_read_input_tokens: 200, output_tokens: 7 } },
    type: 'assistant', uuid: 'fixture-uuid', timestamp: '2026-12-01T10:00:00.000Z',
    cwd: '/fixture/projects/harbor', sessionId: 'fixture-session', gitBranch: 'main', ...line,
  };
}

// The marker as current builds write it: an attachment line of its own.
const org = (id) => ({ parentUuid: 'fixture-parent', isSidechain: false, attachment: { type: 'credential_org', organizationUuid: id },
  type: 'attachment', uuid: 'fixture-uuid', timestamp: '2026-12-01T09:59:00.000Z', entrypoint: 'cli', sessionId: 'fixture-session' });

const session = (home, name = 'fixture-session.jsonl') => join(home, '.claude', 'projects', 'fixture-project', name);

test('via comes from each line\'s entrypoint', async (t) => {
  const home = tempHome(t);
  const cases = [['cli', 'cli'], ['claude-vscode', 'vscode'], ['claude-desktop', 'desktop'], ['sdk-cli', 'sdk'], ['sdk-ts', 'sdk'],
    ['t3-code', 't3-code'], ['fixture-front-end', 'fixture-front-end'], ['constructor', 'constructor'], ['', null], [undefined, null], [7, null]];
  write(session(home), cases.map(([entrypoint], i) => call(`msg_via_${i}`, { entrypoint })));
  const { rows } = await run(home);
  assert.deepEqual(rows.map((row) => row.via), cases.map(([, via]) => via));
  assert.ok(rows.every((row) => !('seat' in row)));
});

test('seat follows the newest organization marker above each line and survives a resumed read', async (t) => {
  const home = tempHome(t);
  const file = session(home);
  write(file, [
    call('msg_seat_0'),
    org('fixture-org-a'), call('msg_seat_1'), call('msg_seat_1'), call('msg_seat_2'),
    org('fixture-org-b'), call('msg_seat_3'),
  ]);
  // A subagent file carries its own markers and never borrows its session's.
  write(join(home, '.claude', 'projects', 'fixture-project', 'fixture-session', 'subagents', 'agent-a.jsonl'), [
    call('msg_seat_sub_0', { isSidechain: true }), org('fixture-org-c'), call('msg_seat_sub_1', { isSidechain: true }),
  ]);
  const first = await run(home);
  assert.deepEqual(first.rows.map((row) => [row.extId, row.seat, row.agent]), [
    ['msg_seat_0', undefined, 'main'], ['msg_seat_1', seatHash('fixture-org-a'), 'main'], ['msg_seat_2', seatHash('fixture-org-a'), 'main'], ['msg_seat_3', seatHash('fixture-org-b'), 'main'],
    ['msg_seat_sub_0', undefined, 'subagent'], ['msg_seat_sub_1', seatHash('fixture-org-c'), 'subagent'],
  ]);
  assert.equal(new Set(first.rows.map((row) => row.extId)).size, first.rows.length);
  // Everything rows carried before stays as it was.
  assert.equal('seat' in first.rows[0], false);
  const { via, seat, ...before } = first.rows[3];
  assert.deepEqual(before, {
    source: 'claude-code', extId: 'msg_seat_3', at: '2026-12-01T10:00:00.000Z', provider: 'anthropic', model: 'fixture-model',
    client: 'Claude Code', project: 'harbor', branch: 'main', session: 'fixture-session', endpoint: 'claude-code', status: 200,
    milliseconds: null, input: 240, cached: 200, cacheWrite: 30, cacheWrite1h: 0, output: 7, reasoning: null, speed: null, geo: null,
    keyHint: null, knownCost: null, agent: 'main', account: null,
  });
  assert.equal(first.summary.rows, 6);
  assert.equal(first.summary.skipped, 0);

  assert.equal((await run(home, first.state)).rows.length, 0);

  // Lines appended later sit below the last marker, which the saved read position remembers.
  fs.appendFileSync(file, text([call('msg_seat_4'), org('fixture-org-a'), call('msg_seat_5'), { ...org(7) }, call('msg_seat_6')]));
  const later = await run(home, first.state);
  assert.deepEqual(later.rows.map((row) => [row.extId, row.seat]), [['msg_seat_4', seatHash('fixture-org-b')], ['msg_seat_5', seatHash('fixture-org-a')], ['msg_seat_6', undefined]]);
  assert.equal((await run(home, later.state)).rows.length, 0);
});
