"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const vm = require("node:vm");
const guard = require("../desktop/spend-guard.cjs");

function fixture(t, name = "Claude O'Brien [home]") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "warning-followups-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const claudeDir = path.join(root, name);
  fs.mkdirSync(claudeDir);
  fs.writeFileSync(path.join(claudeDir, "settings.json"), '{"theme":"light"}');
  return { root, claudeDir, dataDir: path.join(root, "app O'Brien [data]"), amount: 5, executable: process.execPath,
    script: path.resolve(__dirname, "../desktop/spend-guard.cjs"), platform: "linux" };
}

function install(options) {
  guard.install(options);
  const id = guard.folderKey(options.claudeDir);
  const dir = path.join(options.dataDir, "spend-warning");
  const configFile = path.join(dir, `${id}.json`);
  const config = JSON.parse(fs.readFileSync(configFile));
  const samples = path.join(dir, `samples-${id}-${config.generation}`);
  const record = (session, at = new Date().toISOString(), costUsd = 8) => guard.record(options.dataDir, { folder: options.claudeDir, session, at, costUsd });
  return { dir, id, configFile, config, samples, record, settings: path.join(options.claudeDir, "settings.json"),
    retired: path.join(dir, `retired-${id}-${config.generation}`) };
}

test("Windows launcher exits before starting the app when the literal folder has no pending files", t => {
  const options = { ...fixture(t), platform: "win32" };
  const { dir, id, samples } = install(options);
  const launcher = fs.readFileSync(path.join(dir, `usage-harbor-spend-warning-${id}.ps1`), "utf8");
  const literal = `'${samples.replaceAll("'", "''")}'`;
  const gate = `Get-ChildItem -LiteralPath ${literal} -Filter '*.pending' -File -ErrorAction SilentlyContinue | Select-Object -First 1`;
  assert.ok(launcher.includes(`if (-not (${gate})) { exit 0 }`));
  assert.ok(launcher.indexOf(gate) < launcher.indexOf("$env:ELECTRON_RUN_AS_NODE"));
});

test("native PowerShell starts the app once only when a notice is pending", { skip: process.platform !== "win32" && "native PowerShell" }, t => {
  const options = { ...fixture(t), platform: "win32" };
  const marker = path.join(options.root, "invocations.txt");
  options.script = path.join(options.root, "mark-invocation.cjs");
  fs.writeFileSync(options.script, `require("node:fs").appendFileSync(${JSON.stringify(marker)}, "invoked\\n");\n`);
  const { dir, id, record } = install(options);
  const launcher = path.join(dir, `usage-harbor-spend-warning-${id}.ps1`);
  const run = () => {
    const result = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", launcher], {
      input: '{"session_id":"sample"}', encoding: "utf8", timeout: 30000,
      env: { ...process.env, HOME: options.root, USERPROFILE: options.root },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  };
  run();
  assert.equal(fs.existsSync(marker), false);
  record("sample");
  run();
  assert.equal(fs.readFileSync(marker, "utf8"), "invoked\n");
});

test("cleanup retires only matching warning sets when config is damaged and hooks are gone", t => {
  const options = fixture(t);
  const first = install(options);
  const otherDir = path.join(options.root, "other Claude");
  fs.mkdirSync(otherDir);
  const other = install({ ...options, claudeDir: otherDir });
  first.record("first");
  other.record("other");
  const old = `${first.id}-${"8".repeat(32)}`;
  const looksRelated = path.join(first.dir, `samples-${first.id}-another-folder`);
  fs.mkdirSync(looksRelated);
  fs.mkdirSync(path.join(first.dir, `samples-${old}`));
  if (process.platform !== "win32") {
    fs.symlinkSync(other.samples, path.join(first.dir, `samples-${first.id}-${"9".repeat(32)}`));
  }
  const before = fs.readdirSync(first.samples).sort();
  fs.writeFileSync(first.settings, '{"theme":"dark"}');
  fs.writeFileSync(first.configFile, "{broken");
  const needsRepair = guard.status(options);
  assert.equal(needsRepair.cleanupPending, true);
  assert.match(needsRepair.error, /Retry cleanup/);
  assert.equal(guard.uninstall(options).cleanupPending, false);
  assert.deepEqual(fs.readdirSync(first.retired).sort(), before);
  assert.equal(fs.existsSync(path.join(first.dir, `retired-${old}`)), true);
  assert.equal(fs.existsSync(first.samples), false);
  assert.equal(fs.existsSync(other.samples), true);
  assert.equal(fs.existsSync(looksRelated), true);
  assert.equal(fs.readFileSync(first.settings, "utf8"), '{"theme":"dark"}');
});

test("a removed hook suppresses a stored warning in both launch paths", t => {
  const options = fixture(t);
  const { config, configFile, record, settings } = install(options);
  const payload = { session_id: "sample", cost: { total_cost_usd: 9 }, transcript_path: path.join(options.claudeDir, "projects", "work", "sample.jsonl") };
  record("sample");
  assert.match(guard.warning(config, payload), /8\.00/);
  fs.writeFileSync(settings, '{"theme":"dark"}');
  assert.equal(guard.warning(config, payload), null);
  for (const flags of [[], ["--record"]]) {
    const run = spawnSync(process.execPath, [options.script, ...flags, configFile], { input: JSON.stringify(payload),
      encoding: "utf8", env: { ...process.env, HOME: options.root, USERPROFILE: options.root } });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, "");
  }
});

test("a new reading prunes old sessions and keeps current notices", t => {
  const options = fixture(t);
  const { config, samples, record } = install(options);
  const now = new Date("2026-06-08T00:00:00Z");
  const old = new Date(+now - 31 * 86400000).toISOString();
  const recent = new Date(+now - 29 * 86400000).toISOString();
  record("expired", old);
  guard.notify(config, { session_id: "expired" });
  const marker = path.join(samples, fs.readdirSync(samples).find(name => name.endsWith(".warned")));
  fs.utimesSync(marker, new Date(old), new Date(old));
  record("current", recent);
  guard.notify(config, { session_id: "current" });
  record("new", now.toISOString(), 0);
  assert.equal(guard.warning(config, { session_id: "expired" }), null);
  assert.match(guard.warning(config, { session_id: "current" }), /8\.00/);
  assert.equal(guard.notify(config, { session_id: "current" }), null);
  assert.equal(fs.readdirSync(samples).filter(name => name.endsWith(".warned")).length, 1);
});

test("startup prunes retired warning readings in bounded batches", t => {
  const options = fixture(t);
  const { record, samples, retired } = install(options);
  record("old", new Date(Date.now() - 31 * 86400000).toISOString());
  const template = fs.readdirSync(samples).find(name => name.endsWith(".json"));
  for (let i = 0; i < 130; i++) {
    const name = `${i.toString(16).padStart(64, "0")}${template.slice(64)}`;
    fs.copyFileSync(path.join(samples, template), path.join(samples, name));
  }
  guard.uninstall(options);
  const readings = () => fs.readdirSync(retired).filter(name => name.endsWith(".json")).length;
  assert.equal(readings(), 131);
  guard.refresh(options);
  assert.equal(readings(), 3);
  guard.refresh(options);
  assert.equal(readings(), 0);
});

test("Delete readings clears current and retired sample files and markers for just one folder", t => {
  const options = fixture(t);
  const old = install(options);
  old.record("earlier");
  guard.uninstall(options);
  const current = install(options);
  current.record("current");
  guard.notify(current.config, { session_id: "current" });
  const otherDir = path.join(options.root, "other Claude");
  fs.mkdirSync(otherDir);
  const other = install({ ...options, claudeDir: otherDir });
  other.record("other");
  const backup = current.settings + ".usage-harbor-spend-warning-backup";
  const original = [current.settings, backup, current.configFile].map(file => fs.readFileSync(file, "utf8"));
  fs.writeFileSync(path.join(current.samples, "settings.json"), "unrelated");
  if (process.platform !== "win32") {
    fs.symlinkSync(other.samples, path.join(current.dir, `retired-${current.id}-${"9".repeat(32)}`));
  }
  assert.equal(guard.status(options).hasReadings, true);
  guard.deleteReadings(options, current.id);
  assert.equal(guard.status(options).hasReadings, false);
  assert.deepEqual(fs.readdirSync(current.samples), ["settings.json"]);
  assert.deepEqual(fs.readdirSync(old.retired), []);
  assert.deepEqual([current.settings, backup, current.configFile].map(file => fs.readFileSync(file, "utf8")), original);
  assert.match(guard.warning(other.config, { session_id: "other" }), /8\.00/);
  assert.equal(guard.warning(current.config, { session_id: "current" }), null);
  current.record("current");
  assert.match(guard.notify(current.config, { session_id: "current" }), /8\.00/);
});

test("a settings link retargeted during confirmation cannot delete another folder's readings", { skip: process.platform === "win32" }, t => {
  const options = fixture(t);
  const first = install(options);
  const otherDir = path.join(options.root, "other Claude");
  fs.mkdirSync(otherDir);
  const second = install({ ...options, claudeDir: otherDir });
  first.record("first");
  second.record("second");

  const linked = path.join(options.root, "linked Claude");
  fs.mkdirSync(linked);
  const settings = path.join(linked, "settings.json");
  fs.symlinkSync(first.settings, settings);
  const approved = guard.folderKey(linked);
  assert.equal(approved, first.id);
  fs.unlinkSync(settings);
  fs.symlinkSync(second.settings, settings);

  assert.throws(() => guard.deleteReadings({ ...options, claudeDir: linked }, approved), /folder changed/i);
  assert.match(guard.warning(first.config, { session_id: "first" }), /8\.00/);
  assert.match(guard.warning(second.config, { session_id: "second" }), /8\.00/);
});

test("warning rows identify both default folders and match the available repair action", () => {
  const app = fs.readFileSync(path.resolve(__dirname, "../desktop/app.js"), "utf8");
  const css = fs.readFileSync(path.resolve(__dirname, "../desktop/app.css"), "utf8");
  const el = (tag, className, textContent) => ({ tag, className, textContent, children: [], attributes: {},
    append(...children) { this.children.push(...children); }, addEventListener() {},
    setAttribute(key, value) { this.attributes[key] = value; } });
  const rows = [];
  const damaged = { isDefault: true, installed: true, id: "first", dir: "/one/.claude",
    warning: { cleanupPending: true, hasReadings: true, error: "Retry cleanup, then turn it on again." } };
  const moved = { isDefault: true, installed: true, id: "second", dir: "/two/.claude",
    warning: { cleanupPending: true, moved: true, error: "Turn it on again to repair it." } };
  const context = { el, homeName: () => "Default folder", tilde: value => value,
    get: () => ({ replaceChildren: (...items) => rows.push(...items) }), state: { statusline: { folders: [damaged, moved] } } };
  vm.runInNewContext(`${app.slice(app.indexOf("const bridgeFolder ="), app.indexOf("const bridgeName ="))}
    ${app.slice(app.indexOf("let warningKey ="), app.indexOf("const thresholdsOf ="))}\nrenderSpendWarning();`, context);
  const [first, second] = rows.map(row => row.children[0].children);
  assert.match(first[0].textContent, /Default folder.*\/one\/\.claude/);
  assert.match(second[0].textContent, /Default folder.*\/two\/\.claude/);
  assert.equal(second[0].id, "spend-warning-folder-second");
  assert.equal(second[0].tabIndex, -1);
  assert.equal(first[0].children[0].textContent, "Needs repair");
  assert.deepEqual(first.slice(2).map(node => node.textContent), ["Retry cleanup", "Delete readings", damaged.warning.error]);
  assert.equal(second[2].tag, "form");
  assert.match(css, /#spend-warning-list[^{}]*\.error\s*\{[^{}]*margin-top:\s*8px/);
});

test("deleting warning readings requires confirmation for a known folder", async () => {
  const main = fs.readFileSync(path.resolve(__dirname, "../desktop/main.cjs"), "utf8");
  const start = main.indexOf('handler("delete-spend-warning-readings"');
  const end = main.indexOf('handler("show-data-folder"', start);
  const deleted = [];
  let requested = 0;
  let response = 0;
  let folderKey = "approved key";
  let remove;
  const context = {
    window: {}, directory: "app data",
    handler(name, callback) { remove = callback; },
    bridgeHome(id) {
      if (id !== "selected") throw new Error("Unknown folder.");
      return { dir: "selected folder" };
    },
    dialog: { async showMessageBox(window, options) {
      requested++;
      assert.equal(options.defaultId, options.cancelId);
      assert.match(options.detail, /selected folder/);
      folderKey = "changed key";
      return { response };
    } },
    spendWarning: { folderKey: () => folderKey, deleteReadings: (options, key) => deleted.push([options.claudeDir, options.dataDir, key]) },
    notify() {},
  };
  vm.runInNewContext(main.slice(start, end), context);
  await assert.rejects(remove("unknown"), /Unknown folder/);
  assert.equal(requested, 0);
  assert.equal(await remove("selected"), false);
  assert.deepEqual(deleted, []);
  response = 1;
  folderKey = "approved key";
  assert.equal(await remove("selected"), true);
  assert.deepEqual(deleted, [["selected folder", "app data", "approved key"]]);
});
