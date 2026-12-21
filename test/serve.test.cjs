"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const http = require("node:http");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const { openLedger } = require("../desktop/ledger.cjs");
const { createPricer } = require("../desktop/pricing.cjs");
const { runImport } = require("../desktop/importers/host.cjs");
const { extraRoots, hostId } = require("../desktop/remote.cjs");
const { readReportAccounts, resolveServer } = require("../desktop/server-report.cjs");
const { monthlyData, pageData } = require("../desktop/phone.cjs");
const query = require("../desktop/query.cjs");

const root = join(__dirname, "..");
const cli = join(root, "cli", "usage-harbor.cjs");
const now = new Date(2026, 11, 7, 12);
const day = "2026-12-07";
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const fixture = dir => ({
  PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, XDG_CONFIG_HOME: dir, XDG_DATA_HOME: dir,
  APPDATA: dir, LOCALAPPDATA: dir, TMPDIR: dir, TEMP: dir, TMP: dir, TZ: timeZone,
});

async function until(check, message) {
  const expiresAt = Date.now() + 6000;
  while (Date.now() < expiresAt) {
    const result = await check();
    if (result) return result;
    await wait(20);
  }
  assert.fail(message);
}
function request(url) {
  return new Promise((resolve, reject) => {
    http.get(url, { agent: false }, response => {
      response.setEncoding("utf8");
      let body = "";
      response.on("data", chunk => { body += chunk; });
      response.on("error", reject);
      response.on("end", () => resolve({ status: response.statusCode, body }));
    }).on("error", reject);
  });
}
const line = (type, payload) => JSON.stringify({ timestamp: new Date(+now - 60000).toISOString(), type, payload }) + "\n";
function usage(responseId, input, percent) {
  return line("token_usage_record", { response_id: responseId, usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 2 } })
    + line("event_msg", { type: "token_count", rate_limits: { primary: {
      used_percent: percent, window_minutes: 300, resets_at: +now / 1000 + 3600,
    } } });
}

test("serve uses the token-protected loopback page, serial worker imports and a clean Ctrl-C", { skip: process.platform === "win32", timeout: 15000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-serve-"));
  const toolFile = join(dir, ".codex", "sessions", "fixture.jsonl");
  const activities = join(dir, "activity.log");
  const preload = join(dir, "serve-fixture.cjs");
  const expectedFirst = line("session_meta", { id: "fixture", cwd: "/fixture/work" })
    + line("turn_context", { model: "gpt-5" }) + usage("fixture-first", 1000, 20);
  const more = usage("fixture-second", 2000, 45);
  const activity = () => existsSync(activities) ? readFileSync(activities, "utf8").trim().split("\n") : [];
  let child, closed;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    if (closed) await closed;
    rmSync(dir, { recursive: true, force: true });
  });

  mkdirSync(dirname(toolFile), { recursive: true });
  writeFileSync(toolFile, expectedFirst);
  writeFileSync(preload, `const fs = require("node:fs"), path = require("node:path");
const { threadId } = require("node:worker_threads");
const { setTimeout } = require("node:timers/promises");
const importer = require(${JSON.stringify(join(root, "desktop/importers/index.cjs"))});
const create = importer.createImporter;
global.Date = class extends Date {
  constructor(...args) { super(...(args.length ? args : [${+now}])); }
};
importer.createImporter = options => {
  const original = create(options);
  return { async runOnce(progress) {
    const log = ${JSON.stringify(activities)};
    fs.appendFileSync(log, "start " + threadId + "\\n");
    while (!fs.existsSync(path.join(__dirname, "release-" + threadId))) await setTimeout(10);
    const result = await original.runOnce(progress);
    fs.appendFileSync(log, "done " + threadId + "\\n");
    return result;
  } };
};`);

  child = spawn(process.execPath, ["--require", preload, cli, "serve", "--port", "0", "--every", "1s"], { cwd: dir, env: fixture(dir) });
  closed = once(child, "close");
  let output = "", errors = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { errors += chunk; });
  const url = new URL(await until(() => output.split("\n").find(line => /^http:\/\/.+\?token=[a-f\d]{64}$/.test(line)), "Missing token link."));
  assert.equal(url.hostname, "127.0.0.1");
  assert.ok(output.includes(`ssh -L ${url.port}:127.0.0.1:${url.port} <host>`));
  assert.equal((await request(new URL("/", url))).status, 403);
  assert.equal((await request(new URL("/data.json", url))).status, 403);
  const page = await request(url);
  assert.equal(page.status, 200);
  for (const heading of ["Limits", "Today", "This month"]) assert.ok(page.body.includes(`>${heading}</h2>`));
  const data = new URL(url);
  data.pathname = "/data.json";

  const first = await until(() => /^start [1-9]\d*$/.test(activity()[0]) && activity()[0].split(" ")[1], "The immediate import did not run in a worker.");
  await wait(1100);
  assert.deepEqual(activity(), [`start ${first}`]);
  writeFileSync(join(dir, "release-" + first), "");
  await until(() => activity()[1] === `done ${first}`, "The first import did not finish.");
  const firstTotals = JSON.parse((await request(data)).body);
  assert.equal(firstTotals.today[0].tokens, 1002);
  assert.equal(firstTotals.limits[0].usedPercent, 20);
  assert.ok(firstTotals.today[0].cost > 0);

  appendFileSync(toolFile, more);
  const second = await until(() => /^start [1-9]\d*$/.test(activity()[2]) && activity()[2].split(" ")[1], "The interval did not start a second worker.");
  assert.notEqual(second, first);
  assert.equal(child.kill("SIGINT"), true);
  await until(async () => {
    try { await request(data); }
    catch (error) {
      if (error.code === "ECONNREFUSED") return true;
      // Closing active connections can reset or break a request that was already in flight.
      if (error.code !== "ECONNRESET" && error.code !== "EPIPE") throw error;
    }
    return false;
  }, "The listener stayed open during shutdown.");
  assert.equal(child.exitCode, null);
  writeFileSync(join(dir, "release-" + second), "");
  assert.deepEqual(await closed, [0, null], errors);
  assert.deepEqual(activity(), [`start ${first}`, `done ${first}`, `start ${second}`, `done ${second}`]);
  assert.equal(readFileSync(toolFile, "utf8"), expectedFirst + more);

  const reportDir = process.platform === "darwin" ? join(dir, "Library", "Application Support") : dir;
  const serverDir = join(reportDir, "Usage Harbor Server");
  assert.equal(existsSync(join(reportDir, "Usage Harbor")), false);
  assert.equal(existsSync(join(serverDir, "usage.sqlite-wal")), false);
  assert.equal(existsSync(join(serverDir, "usage.sqlite-shm")), false);
  const db = query.open(serverDir);
  let headless;
  try { headless = pageData(db, now); }
  finally { db.close(); }
  assert.equal(headless.today[0].tokens, 3004);
  assert.equal(headless.limits[0].usedPercent, 45);

  const desktopDir = join(dir, "desktop");
  const mirror = join(desktopDir, "remote");
  const server = { host: "fixture", id: hostId("fixture") };
  const copied = join(mirror, server.id, ".codex", "sessions", "fixture.jsonl");
  mkdirSync(dirname(copied), { recursive: true });
  cpSync(toolFile, copied);
  writeFileSync(join(desktopDir, "settings.json"), JSON.stringify({ servers: [server] }));
  const ledger = openLedger(join(desktopDir, "usage.sqlite"));
  try {
    ledger.setPricer(createPricer());
    await runImport({ home: join(dir, "empty"), env: fixture(dir), platform: process.platform,
      extraRoots: extraRoots(mirror, [server]).map(root => ({ ...root, server: server.id })),
      onBatch: batch => ledger.commitImport(batch),
    });
  } finally { ledger.close(); }
  const synced = query.open(desktopDir);
  try {
    const scope = resolveServer(readReportAccounts(desktopDir), server.host);
    const totals = since => monthlyData(synced, { since, until: day, server: scope }).monthly.map(row => ({ ...row, tool: "Codex" }));
    assert.deepEqual(headless.today, totals(day));
    assert.deepEqual(headless.monthly, totals(day.slice(0, 7) + "-01"));
    const [syncedLimit] = query.limits(synced, { now, server: scope });
    assert.equal(headless.limits[0].usedPercent, syncedLimit.usedPercent);
    assert.equal(headless.limits[0].resetsAt, syncedLimit.resetsAt);
  } finally { synced.close(); }
});

test("serve rejects invalid options and fails closed without a suitable LAN address", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-serve-options-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const preload = join(dir, "interfaces.cjs");
  writeFileSync(preload, 'require("node:os").networkInterfaces = () => ({ public: [{ family: "IPv4", address: "8.8.8.8", netmask: "255.255.255.0" }] });');
  for (const [flags, message] of [
    [["--port", "-1"], /Use a port/],
    [["--port", "65536"], /Use a port/],
    [["--port"], /Use a port/],
    [["--every", "0s"], /Invalid import interval/],
    [["--every", "9999999h"], /Invalid import interval/],
    [["--every", "10"], /Invalid import interval/],
    [["--lan", "--lan"], /Duplicate serve option/],
    [["--unknown"], /Invalid serve arguments/],
    [["--lan"], /No suitable private IPv4 address/],
  ]) {
    const result = spawnSync(process.execPath, ["--require", preload, cli, "serve", ...flags], { env: fixture(dir), encoding: "utf8" });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, message);
    assert.equal(result.stdout, "");
  }
});

test("opt-in LAN mode uses a single private address and warns about HTTP", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-serve-lan-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const preload = join(dir, "interfaces.cjs");
  writeFileSync(preload, `const assert = require("node:assert/strict");
require("node:os").networkInterfaces = () => ({
  public: [{ family: "IPv4", address: "8.8.8.8", netmask: "255.255.255.0" }],
  local: [{ family: "IPv4", address: "10.42.0.7", netmask: "255.255.255.0" }],
});
require(${JSON.stringify(join(root, "desktop/phone.cjs"))}).start = async ({ address, netmask, port }) => {
  assert.deepEqual([address, netmask, port], ["10.42.0.7", "255.255.255.0", 8765]);
  return {
    url: "http://10.42.0.7:8765/?token=fixture",
    server: { listening: true, close() { this.listening = false; }, closeAllConnections() {} },
  };
};
require(${JSON.stringify(join(root, "desktop/importers/host.cjs"))}).runImport = async () => {
  setImmediate(() => process.emit("SIGTERM"));
  return { sources: [] };
};`);
  const result = spawnSync(process.execPath, ["--require", preload, cli, "serve", "--lan"], {
    env: fixture(dir), encoding: "utf8", timeout: 6000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "http://10.42.0.7:8765/?token=fixture\n");
  assert.match(result.stderr, /^Warning: LAN access uses unencrypted HTTP\./m);
});

test("serve discovery leaves the packaged CLI help and reports usable", t => {
  const dir = mkdtempSync(join(tmpdir(), "harbor-serve-package-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pkg = require("../packaging/npm/package.json");
  for (const file of ["packaging/npm/prepare.cjs", "packaging/npm/package.json", ...pkg.files]) {
    const target = join(dir, file);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(root, file), target);
  }
  const env = { ...fixture(dir), USAGE_HARBOR_DATA: dir };
  const run = (...args) => spawnSync(process.execPath, args, { cwd: dir, env, encoding: "utf8" });
  const prepare = run(join(dir, "packaging/npm/prepare.cjs"));
  assert.equal(prepare.status, 0, prepare.stderr);
  const npmCli = join(dir, "packaging", "npm", pkg.bin["usage-harbor"]);
  assert.match(run(cli, "--help").stdout, /serve \[--port 8765\]/);
  const help = run(npmCli, "--help");
  assert.equal(help.status, 0, help.stderr);
  assert.doesNotMatch(help.stdout, /serve \[/);
  const serve = run(npmCli, "serve");
  assert.equal(serve.status, 2, serve.stderr);
  assert.equal(serve.stderr, "Run serve from a Usage Harbor release checkout.\n");

  const ledger = openLedger(join(dir, "usage.sqlite"));
  ledger.insert([{ source: "codex", at: now.toISOString(), model: "fixture", input: 42 }]);
  ledger.close();
  const fromCheckout = run(cli, "daily", "--json");
  const fromPackage = run(npmCli, "daily", "--json");
  assert.equal(fromPackage.status, 0, fromPackage.stderr);
  assert.equal(JSON.parse(fromPackage.stdout)[0].input, 42);
  assert.equal(fromPackage.stdout, fromCheckout.stdout);
  assert.equal(fromPackage.stderr, fromCheckout.stderr);
});
