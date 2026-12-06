"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { openLedger } = require("../desktop/ledger.cjs");
const query = require("../desktop/query.cjs");

function track(t, resource) {
  t.handles.add(resource);
  return resource;
}
function close(t, resource) {
  resource.close();
  t.handles.delete(resource);
}
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-query-"));
  t.handles = new Set();
  t.after(() => {
    for (const resource of t.handles) resource.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ledger = track(t, openLedger(join(dir, "usage.sqlite")));
  ledger.insert([{ source: "codex", at: "2026-12-01T00:15:00.000Z", project: "/synthetic/work/project", session: "session-a", model: "model-a", input: 100, cached: 20, output: 10, knownCost: 2 }]);
  const now = new Date();
  const reset = new Date(now.getTime() + 3600000).toISOString();
  ledger.upsertSeat({ seat: "sample-seat", source: "codex", label: "Work" });
  ledger.setLimit("codex", { at: now.toISOString(), seat: "sample-seat", windows: [{ name: "5 hour", windowMinutes: 300, usedPercent: 90, resetsAt: reset }] });
  ledger.upsertSeat({ seat: "second-seat", source: "codex", label: "Other" });
  ledger.setLimit("codex", { at: now.toISOString(), seat: "second-seat", isDefault: false, windows: [{ name: "5 hour", windowMinutes: 300, usedPercent: 25, resetsAt: reset }] });
  const expected = ledger.limits(now).codex;
  close(t, ledger);
  return { dir, now, expected };
}
const cli = join(__dirname, "../cli/usage-harbor.cjs");
function run(dir, args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, TZ: "America/Los_Angeles", NODE_NO_WARNINGS: "1" } });
}
test("queries return local dates and read-only usage reports", t => {
  const { dir } = fixture(t);
  const db = track(t, query.open(dir));
  assert.throws(() => db.exec("DELETE FROM calls"), /readonly/i);
  const day = new Date("2026-12-01T00:15:00Z");
  const local = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  assert.deepEqual(query.daily(db, { since: local, until: local })[0], { day: local, tool: "codex", model: "model-a", input: 100, cached: 20, output: 10, cost: 2, unpriced: 0, partial: false });
  assert.equal(query.monthly(db, {})[0].tokens, 110);
  assert.equal(query.sessions(db, {})[0].project, "project");
  assert.deepEqual(query.daily(db, { tool: "claude-code" }), []);
});
test("limits match the Overview window and seat", t => {
  const { dir, now, expected } = fixture(t);
  const db = track(t, query.open(dir));
  const row = query.limits(db, { now }).find(item => item.account === "Work");
  assert.deepEqual([row.account, row.usedPercent, row.resetsAt, row.source, row.readAt, row.runOutAt],
    ["Work", expected.usedPercent, expected.resetsAt, expected.origin, expected.observedAt, expected.runOutAt]);
  assert.ok(Date.parse(row.runOutAt) > now.getTime());
  assert.ok(Date.parse(row.runOutAt) < Date.parse(row.resetsAt));
  assert.equal(row.ageMs, 0);
  assert.deepEqual(query.limits(db, { now }).map(item => item.account).sort(), ["Other", "Work"]);
  assert.deepEqual(query.limits(db, { now: new Date(now.getTime() + 7200000) }), []);
});
test("CLI JSON commands, date filters and argument errors", t => {
  const { dir } = fixture(t);
  for (const cmd of ["daily", "monthly", "session", "limits"]) {
    const result = run(dir, [cmd, "--json"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).length, cmd === "limits" ? 2 : 1);
  }
  const daily = run(dir, ["daily", "--json", "--since", "2026-11-30", "--until", "2026-11-30"]);
  assert.equal(JSON.parse(daily.stdout)[0].day, "2026-11-30");
  for (const args of [["bad"], ["daily", "--since", "2026-02-30"], ["daily", "--tool", "bad"], ["daily", "--json", "--json"], ["daily", "--until"]]) assert.equal(run(dir, args).status, 2);
  assert.match(run(dir, ["daily"]).stdout, /model-a/);
  const missing = spawnSync(process.execPath, [cli, "daily"], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: join(dir, "missing") } });
  assert.equal(missing.status, 1);
  assert.equal(missing.stderr, "Ledger not found.\n");
});

test("unpriced and mixed costs remain visible in queries and CLI", t => {
  const { dir } = fixture(t);
  const ledger = track(t, openLedger(join(dir, "usage.sqlite")));
  ledger.insert([
    { source: "codex", at: "2026-12-01T00:20:00Z", session: "session-a", model: "model-a", input: 5 },
    { source: "claude-code", at: "2026-12-01T00:20:00Z", session: "session-b", model: "model-b", input: 5 },
  ]);
  close(t, ledger);
  const db = track(t, query.open(dir));
  for (const report of [query.daily, query.monthly, query.sessions]) {
    const rows = report(db, {});
    const mixed = rows.find(row => row.tool === "codex");
    const unknown = rows.find(row => row.tool === "claude-code");
    assert.deepEqual([mixed.cost, mixed.unpriced, mixed.partial], [2, 1, true]);
    assert.deepEqual([unknown.cost, unknown.unpriced, unknown.partial], [null, 1, false]);
  }
  for (const command of ["daily", "monthly", "session"]) {
    const rows = JSON.parse(run(dir, [command, "--json"]).stdout);
    assert.deepEqual(rows.map(row => [row.cost, row.unpriced, row.partial]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))), [[2, 1, true], [null, 1, false]]);
    const table = run(dir, [command]).stdout;
    assert.match(table, /unpriced/);
    assert.match(table, /partial/);
    assert.match(table, /true/);
  }
});

test("limits retain stale reading and unlimited plan details", t => {
  const { dir, now } = fixture(t);
  const ledger = track(t, openLedger(join(dir, "usage.sqlite")));
  const at = new Date(now.getTime() - 30 * 60000).toISOString();
  const reset = new Date(now.getTime() + 3600000).toISOString();
  ledger.setLimit("copilot", { at, windows: [{ name: "monthly", usedPercent: null, used: 42, entitlement: 300, unlimited: true, resetsAt: reset }] });
  ledger.insert([{ source: "copilot", at: new Date(now.getTime() - 5 * 60000).toISOString(), input: 1, knownCost: 0 }]);
  const expected = ledger.limits(now).copilot;
  close(t, ledger);
  const db = track(t, query.open(dir));
  const row = query.limits(db, { now }).find(item => item.provider === "copilot");
  assert.equal(expected.usedSince, true);
  assert.deepEqual([row.usedSince, row.used, row.entitlement, row.unlimited], [true, 42, 300, true]);
});
test("CLI renders a large session report without argument overflow", t => {
  const { dir } = fixture(t);
  const db = track(t, new DatabaseSync(join(dir, "usage.sqlite")));
  db.exec("BEGIN");
  const insert = db.prepare("INSERT INTO calls (source, at, endpoint, status, session, input, cost) VALUES ('codex', '2026-12-01T00:15:00.000Z', 'codex', 200, ?, 1, 0)");
  for (let i = 0; i < 130000; i++) insert.run(`synthetic-${i}`);
  db.exec("COMMIT");
  close(t, db);
  const result = run(dir, ["session"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /synthetic-129999/);
});

test("session fills a missing project from a later call", t => {
  const { dir } = fixture(t);
  const ledger = track(t, openLedger(join(dir, "usage.sqlite")));
  ledger.insert([{ source: "codex", at: "2026-12-01T00:21:00Z", session: "session-c", input: 1 },
    { source: "codex", at: "2026-12-01T00:22:00Z", session: "session-c", project: "/synthetic/later", input: 1 }]);
  close(t, ledger);
  const db = track(t, query.open(dir));
  assert.equal(query.sessions(db, {}).find(row => row.session === "session-c").project, "later");
});
test("estimated limits retain block details and match date filters", t => {
  const { dir, now } = fixture(t);
  const ledger = track(t, openLedger(join(dir, "usage.sqlite")));
  ledger.insert([{ source: "claude-code", at: now.toISOString(), input: 1, knownCost: 3 }]);
  const expected = ledger.limits(now).claude;
  close(t, ledger);
  const db = track(t, query.open(dir));
  const row = query.limits(db, { now }).find(item => item.provider === "claude");
  assert.deepEqual([row.kind, row.cost, row.calls, row.start, row.end], ["estimate", expected.cost, expected.calls, expected.start, expected.end]);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now);
  const result = run(dir, ["limits", "--json", "--since", day, "--until", day]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).find(item => item.provider === "claude").kind, "estimate");
});

test("stale readings do not present a run-out forecast as current", t => {
  const { dir, now } = fixture(t);
  const ledger = track(t, openLedger(join(dir, "usage.sqlite")));
  const at = new Date(now.getTime() - 20 * 60000).toISOString();
  const resetsAt = new Date(now.getTime() + 3600000).toISOString();
  ledger.setLimit("claude", { at, windows: [{ name: "5 hour", windowMinutes: 300, usedPercent: 85, resetsAt }] });
  ledger.insert([{ source: "claude-code", at: new Date(now.getTime() - 5 * 60000).toISOString(), input: 1, knownCost: 0 }]);
  const expected = ledger.limits(now).claude;
  close(t, ledger);
  assert.equal(expected.usedSince, true);
  assert.ok(Date.parse(expected.runOutAt) > now.getTime());
  const db = track(t, query.open(dir));
  const row = query.limits(db, { now }).find(item => item.provider === "claude");
  assert.equal(row.usedSince, true);
  assert.equal(row.runOutAt, null);
  const result = run(dir, ["limits", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).find(item => item.provider === "claude").runOutAt, null);
});

test("data directory override takes precedence over the application home", t => {
  const { dir } = fixture(t);
  const env = { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_HOME: dir, NODE_NO_WARNINGS: "1" };
  const args = [cli, "daily", "--json"];
  assert.equal(spawnSync(process.execPath, args, { env }).status, 0);
  assert.equal(spawnSync(process.execPath, args, { env: { ...env, USAGE_HARBOR_DATA: join(dir, "missing") } }).status, 1);
});


test("maximum until includes rows through the last local day", t => {
  const { dir } = fixture(t);
  const db = track(t, new DatabaseSync(join(dir, "usage.sqlite")));
  db.prepare("INSERT INTO calls (source, at, endpoint, status, session, model, input, cost) VALUES ('codex', ?, 'codex', 200, ?, ?, 1, 0.123456)")
    .run("9999-12-31T23:59:59.999Z", "last-session", "last-model");
  close(t, db);
  for (const command of ["daily", "monthly", "session"]) {
    const result = run(dir, [command, "--until", "9999-12-31", "--json"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).length, 2);
  }
});

test("tables format costs and escape control characters from logs", t => {
  const { dir } = fixture(t);
  const db = track(t, new DatabaseSync(join(dir, "usage.sqlite")));
  db.prepare("INSERT INTO calls (source, at, endpoint, status, session, project, model, input, cost) VALUES ('codex', '2026-12-01T00:15:00.000Z', 'codex', 200, ?, ?, ?, 1, 0.123456)")
    .run("bad\x1b[31m\tname", "/synthetic/bad\r\nproject", "bad\x01\x7f\x9fmodel");
  close(t, db);
  for (const command of ["daily", "monthly", "session"]) {
    const result = run(dir, [command]);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
    assert.equal(result.stdout.trimEnd().split("\n").length, command === "monthly" ? 2 : 3);
  }
  assert.match(run(dir, ["daily"]).stdout, /bad\\u0001\\u007f\\u009fmodel/);
  assert.match(run(dir, ["session"]).stdout, /bad\\u001b\[31m\\u0009name/);
  assert.match(run(dir, ["session"]).stdout, /bad\\u000d\\u000aproject/);
});


test("table costs use the existing currency format", t => {
  const { dir } = fixture(t);
  const db = track(t, new DatabaseSync(join(dir, "usage.sqlite")));
  db.prepare("UPDATE calls SET cost = 0.123456").run();
  close(t, db);
  for (const command of ["daily", "monthly", "session"]) {
    const result = run(dir, [command]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\$0\.12/);
    assert.doesNotMatch(result.stdout, /0\.123456/);
  }
});


test("maximum until excludes the next local year in a positive offset", t => {
  const { dir } = fixture(t);
  const db = track(t, new DatabaseSync(join(dir, "usage.sqlite")));
  const insert = db.prepare("INSERT INTO calls (source, at, endpoint, status, session, model, input, cost) VALUES ('codex', ?, 'codex', 200, ?, ?, 1, 1)");
  insert.run("9999-12-30T09:00:00.000Z", "last-valid", "last-valid");
  insert.run("9999-12-31T23:59:59.999Z", "next-year", "next-year");
  close(t, db);
  const env = { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, USAGE_HARBOR_DATA: dir, TZ: "Pacific/Kiritimati", NODE_NO_WARNINGS: "1" };
  for (const until of ["9999-12-30", "9999-12-31"]) {
    const result = spawnSync(process.execPath, [cli, "daily", "--json", "--until", until], { encoding: "utf8", env });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).map(row => row.model), ["model-a", "last-valid"]);
  }
  const since = spawnSync(process.execPath, [cli, "daily", "--json", "--since", "9999-12-31"], { encoding: "utf8", env });
  assert.equal(since.status, 0, since.stderr);
  assert.deepEqual(JSON.parse(since.stdout).map(row => row.model), ["next-year"]);
});

test("CLI tells users to upgrade an old ledger without changing it", t => {
  const { dir } = fixture(t);
  const db = new DatabaseSync(join(dir, "usage.sqlite"));
  db.exec("DROP INDEX calls_session_totals; ALTER TABLE calls DROP COLUMN granularity");
  db.close();
  for (const command of ["daily", "monthly", "session", "limits"]) {
    const result = run(dir, [command, "--json"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /open Usage Harbor once to update its data/i);
  }
  const check = new DatabaseSync(join(dir, "usage.sqlite"), { readOnly: true });
  assert.ok(!check.prepare("PRAGMA table_info(calls)").all().some(column => column.name === "granularity"));
  check.close();
});

test("CLI data directory is reusable without running a command", t => {
  const { dir } = fixture(t);
  const result = spawnSync(process.execPath, ["-e", `const cli = require(${JSON.stringify(cli)}); process.stdout.write(cli.dataDirectory());`], {
    encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, USAGE_HARBOR_DATA: dir, NODE_NO_WARNINGS: "1" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, dir);
  assert.equal(result.stderr, "");
});

test("CLI prints usage for help and no arguments, and points unknown commands to --help", t => {
  const { dir } = fixture(t);
  for (const args of [[], ["--help"], ["-h"], ["help"]]) {
    const result = run(dir, args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    for (const token of ["daily", "monthly", "session", "limits", "digest --week [--html]", "mcp", "--json", "--since YYYY-MM-DD", "--until YYYY-MM-DD", "--tool <id>", "--week", "--html", "USAGE_HARBOR_DATA"]) {
      assert.ok(result.stdout.includes(token), `Missing ${token} for args ${JSON.stringify(args)}`);
    }
  }
  const bad = run(dir, ["bogus"]);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /Unknown command\./);
  assert.match(bad.stderr, /--help/);
});
