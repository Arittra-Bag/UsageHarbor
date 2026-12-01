"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync, statSync, readFileSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { openSecrets } = require("../desktop/secrets.cjs");

// Fixture keys are built from parts so secret scanners never mistake them for real ones.
const ADMIN = ["sk", "admin", "fixture", "value"].join("-");
const ENV_ADMIN = ["sk", "admin", "fixture", "environment"].join("-");

test("admin key is saved owner-only, read back, overridden by the environment and removable", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-secrets-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "secrets.json");
  const secrets = openSecrets(file, {});
  assert.deepEqual(secrets.status(), { openai: false, fromEnvironment: false });
  assert.throws(() => secrets.adminKey(), /Save an OpenAI Admin key/);
  assert.throws(() => secrets.saveAdminKey(["sk", "proj", "fixture", "notadmin"].join("-")), /starts with sk-admin-/);
  assert.equal(existsSync(file), false);

  secrets.saveAdminKey("  " + ADMIN + "  ");
  assert.equal(secrets.adminKey(), ADMIN);
  assert.deepEqual(secrets.status(), { openai: true, fromEnvironment: false });
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);

  const fromEnv = openSecrets(file, { OPENAI_ADMIN_KEY: ENV_ADMIN });
  assert.equal(fromEnv.adminKey(), ENV_ADMIN);
  assert.equal(fromEnv.status().fromEnvironment, true);

  secrets.saveAdminKey("");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {});
  assert.equal(secrets.status().openai, false);
});
