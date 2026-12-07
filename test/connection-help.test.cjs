'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const remote = require('../desktop/remote.cjs');
const { withLoginNameHelp } = require('../desktop/connection-help.cjs');

const hosts = ['build-box.example', 'deployer@build-box.example'];
const hint = "By default, ssh logs in with this computer's user name. If the server uses a different name, type name@build-box.example.";

function assertHelp(message, host, keyHelp = false) {
  const steps = remote.steps(message, { host, platform: 'linux' });
  const needsLoginName = !host.includes('@');
  const help = withLoginNameHelp(steps, host);
  assert.deepEqual(help, needsLoginName ? [...(steps ?? []), { text: hint }] : steps);
  assert.equal((help ?? []).some((step) => /passphrase|key file/i.test(step.text)), keyHelp, message);
}

test('connection failures add the typed host to the user-name hint and reserve key help for key errors', () => {
  const failures = [
    ['WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!', 255, /host key changed/],
    ['Host key verification failed.', 255, /does not trust/],
    ['deployer@build-box.example: Permission denied (publickey,password).', 255, /refused the login/, true],
    ['Received disconnect: Too many authentication failures', 255, /refused the login/, true],
    ['Load key "/keys/private-test-path": bad permissions', 1, /refused the login/, true],
    ['Operation timed out', 255, /did not answer in time/],
    ['Could not resolve hostname build-box.example', 255, /No server with that name/],
    ['Connection refused', 255, /refused the connection/],
    ['No route to host', 255, /could not be reached/],
    ["tar: unrecognized option '--null'", 1, /tar: unrecognized option/],
    ['sh: setup: Permission denied', 1, /sh: setup: Permission denied/],
    ['sh: command failed', 1, /sh: command failed/],
    ['', 1, /code 1.*ssh printed nothing/],
  ];
  for (const [stderr, code, reason, keyHelp] of failures) {
    const message = remote.explain(stderr, code, true);
    assert.match(message, reason);
    assert.doesNotMatch(message, /private-test-path/);
    for (const host of hosts) assertHelp(message, host, keyHelp);
  }
});

test('a missing SSH program shows installation help for either host form', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'connection-help-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const host of hosts) {
    await assert.rejects(remote.probe({ host, ssh: join(dir, 'missing-ssh') }), (error) => {
      assert.match(error.message, /ssh was not found/);
      assertHelp(error.message, host);
      return true;
    });
  }
});

test('the connection probe reports what a failed SSH process printed', { skip: process.platform === 'win32' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'connection-help-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ssh = join(dir, 'fake-ssh');
  for (const [script, reason] of [
    ['exit 1', /code 1.*ssh printed nothing/],
    ["printf 'Shell initialization failed\n'\nexit 1", /Shell initialization failed/],
    ["printf 'Setup failed\n' >&2\nexit 1", /Setup failed/],
    ["printf 'Welcome message\n'\nexit 0", /printed text when ssh logged in/],
  ]) {
    writeFileSync(ssh, '#!/bin/sh\n' + script + '\n', { mode: 0o700 });
    for (const host of hosts) {
      await assert.rejects(remote.probe({ host, ssh }), (error) => {
        assert.match(error.message, reason);
        assertHelp(error.message, host);
        return true;
      });
    }
  }
});
