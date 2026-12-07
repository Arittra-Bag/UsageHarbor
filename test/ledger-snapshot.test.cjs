"use strict";

const assert = require("node:assert/strict");
const { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { sessionsWithContext } = require("../desktop/context-fill.cjs");
const { openLedger, RANGES } = require("../desktop/ledger.cjs");
const { createLedgerSnapshots } = require("../desktop/ledger-snapshot.cjs");

const options = { now: new Date("2026-11-01T08:30:00Z"), days: 30, timeZone: "America/New_York" };
const at = "2026-11-01T07:00:00Z";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-snapshot-"));
  const filename = join(dir, "usage.sqlite");
  const ledger = openLedger(filename);
  const reader = createLedgerSnapshots(filename);
  t.after(async () => {
    await reader.close();
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const add = (session, account) => ledger.commitImport({ rows: [
    { at, source: "codex", agent: "main", session, account, via: "VS Code", model: "gpt-6.2-sol", input: 125_000, knownCost: 1 },
  ] });
  return { dir, filename, ledger, reader, add };
}

test("state snapshots match the existing report and see committed WAL writes", async t => {
  const { filename, ledger, reader, add } = fixture(t);
  add("primary", null);
  add("secondary", "work");
  ledger.setLimit("codex", { at, seat: "work-seat", windows: [
    { name: "5 hour", usedPercent: 45, windowMinutes: 300, resetsAt: "2026-11-01T10:00:00Z" },
  ] });
  const database = readFileSync(filename);
  const wal = readFileSync(filename + "-wal");
  assert.ok(wal.length > 32);

  for (const days of RANGES) {
    const range = { ...options, days };
    const snapshot = await reader.read(range);
    const expected = ledger.report({ ...range, windowDetails: true, contextFill: sessionsWithContext });
    assert.equal(JSON.stringify(snapshot.report), JSON.stringify(expected));
    assert.equal(snapshot.report.sessions.find(row => row.id === "primary").contextFill.share, 0.25);
    assert.deepEqual(snapshot.sources, structuredClone(ledger.sources()));
  }
  assert.deepEqual(readFileSync(filename), database);
  assert.deepEqual(readFileSync(filename + "-wal"), wal);
});

test("queued states reuse source counts and an import invalidates a pending count", async t => {
  const { ledger, reader, add } = fixture(t);
  add("primary", null);
  const pending = reader.read(options);
  const sameCache = reader.read({ ...options, days: 7 });
  await Promise.resolve();
  reader.invalidateSources();
  const [first, second] = await Promise.all([pending, sameCache]);
  assert.strictEqual(second.sources, first.sources);
  assert.equal(second.report.range, 7);

  add("after-import", null);
  const updated = await reader.read(options);
  assert.deepEqual(updated.sources, structuredClone(ledger.sources()));
  assert.equal(updated.report.totals.calls, 2);
  add("during-cache", null);
  const warm = await reader.read(options);
  assert.strictEqual(warm.sources, updated.sources);
  assert.equal(warm.report.totals.calls, 3);

  const later = Date.now() + 10_001;
  t.mock.method(Date, "now", () => later);
  assert.deepEqual((await reader.read(options)).sources, structuredClone(ledger.sources()));
});

test("a read failure is reported and does not poison later snapshots", async t => {
  const { dir } = fixture(t);
  const filename = join(dir, "unavailable.sqlite");
  const reader = createLedgerSnapshots(filename);
  t.after(() => reader.close());
  await assert.rejects(reader.read(options), /unable to open database file/i);
  assert.equal(existsSync(filename), false);
  const ledger = openLedger(filename);
  ledger.close();
  await assert.rejects(reader.read({ ...options, days: 3 }), /Unknown range/);
  assert.equal((await reader.read(options)).report.range, 30);

  const corruptPath = join(dir, "corrupt.sqlite");
  const corrupt = createLedgerSnapshots(corruptPath);
  t.after(() => corrupt.close());
  writeFileSync(corruptPath, "not a database");
  await assert.rejects(corrupt.read(options), /file is not a database/i);
  assert.equal(readFileSync(corruptPath, "utf8"), "not a database");
});

test("closing rejects the active read and queued reads", async t => {
  const { reader } = fixture(t);
  const active = assert.rejects(reader.read(options), /reader is closed/);
  const queued = assert.rejects(reader.read(options), /reader is closed/);
  await Promise.resolve();
  await reader.close();
  await Promise.all([active, queued]);
  await assert.rejects(reader.read(options), /reader is closed/);
});

test("the packaged worker runs using only files unpacked next to app.asar", async t => {
  const { dir, filename } = fixture(t);
  const root = join(__dirname, "..");
  const config = readFileSync(join(root, "electron-builder.yml"), "utf8").replace(/\r\n/g, "\n");
  const packed = join(dir, "app.asar", "desktop");
  const unpacked = join(dir, "app.asar.unpacked", "desktop");
  mkdirSync(packed, { recursive: true });
  mkdirSync(unpacked, { recursive: true });
  assert.match(config, /^  - desktop\/\*\*\/\*\.cjs$/m);
  copyFileSync(join(root, "desktop", "ledger-snapshot.cjs"), join(packed, "ledger-snapshot.cjs"));
  const unpack = /^asarUnpack:\n((?:  - .+\n)+)/m.exec(config)[1];
  for (const [, name] of unpack.matchAll(/^  - desktop\/([\w.-]+\.cjs)$/gm)) {
    copyFileSync(join(root, "desktop", name), join(unpacked, name));
  }
  const reader = require(join(packed, "ledger-snapshot.cjs")).createLedgerSnapshots(filename);
  t.after(() => reader.close());
  assert.equal((await reader.read(options)).report.range, 30);
});
