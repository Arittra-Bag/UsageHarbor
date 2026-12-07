"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const limits = require("../desktop/statusline.cjs");
const warning = require("../desktop/spend-guard.cjs");

function fixture(t, bytes) {
  const root = mkdtempSync(join(tmpdir(), "settings-text-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const claudeDir = join(root, "claude");
  const dataDir = join(root, "data");
  const file = join(claudeDir, "settings.json");
  mkdirSync(claudeDir);
  writeFileSync(file, bytes);
  const options = { claudeDir, dataDir, amount: 5, executable: process.execPath,
    script: resolve(__dirname, "../desktop/spend-guard.cjs"), platform: "linux" };
  return { claudeDir, dataDir, file, options };
}

const examples = [
  ["UTF-8 BOM", '\uFEFF{"theme": "dark"', "}"],
  ["CRLF", '{\r\n\t"theme": "dark"', "\r\n}\r\n"],
  ["duplicate key", '{"theme": "first", "th\\u0065me": "last"', "}"],
  ["wide integer", '{"counter": 9007199254740993', "}"],
];

for (const [name, feature, property] of [["limits line", limits, "statusLine"], ["spend warning", warning, "hooks"]]) {
  for (const [label, before, after] of examples) {
    test(`${name} preserves ${label} on install and undo`, t => {
      const original = Buffer.from(before + after);
      const f = fixture(t, original);
      const result = feature.install(f.options);
      assert.equal(result.error, null);
      assert.equal(result.installed, true);

      const installed = readFileSync(f.file);
      const split = installed.length - Buffer.byteLength(after);
      assert.deepEqual(installed.subarray(0, Buffer.byteLength(before)), Buffer.from(before));
      assert.deepEqual(installed.subarray(split), Buffer.from(after));
      const added = installed.subarray(Buffer.byteLength(before), split).toString();
      const entry = JSON.parse("{" + added.slice(1) + "}");
      assert.deepEqual(Object.keys(entry), [property]);
      if (label === "CRLF") assert.equal(/(?<!\r)\n/.test(added), false);

      assert.equal(feature.uninstall(f.options).installed, false);
      assert.deepEqual(readFileSync(f.file), original);
      assert.deepEqual(readdirSync(f.claudeDir), ["settings.json"]);
    });
  }

  for (const [kind, bytes, message] of [
    ["invalid UTF-8", Buffer.from('{"name":"\xff"}', "latin1"), /must be UTF-8.*Nothing was changed/],
    ["deeply nested JSON", Buffer.from('{"nested":' + "[".repeat(130) + "0" + "]".repeat(130) + "}"), /could not safely edit.*Nothing was changed/],
    ["an edit beyond the read limit", Buffer.from('{"payload":"' + "x".repeat(1048576 - 14) + '"}'), /could not safely edit.*Nothing was changed/],
  ]) {
    test(`${name} refuses ${kind} before writing any files`, t => {
      const f = fixture(t, bytes);
      if (feature === limits) assert.match(feature.install(f.options).error, message);
      else assert.throws(() => feature.install(f.options), message);
      assert.deepEqual(readFileSync(f.file), bytes);
      assert.deepEqual(readdirSync(f.claudeDir), ["settings.json"]);
      assert.equal(existsSync(f.dataDir), false);
    });
  }
  test(`${name} leaves settings and backup intact when undo would expose a duplicate key`, t => {
    const f = fixture(t, '{"theme":"dark"}');
    assert.equal(feature.install(f.options).installed, true);
    const installed = readFileSync(f.file, "utf8");
    const edited = `{"${property}":{},${installed.slice(1)}`;
    writeFileSync(f.file, edited);
    const before = readdirSync(f.dataDir, { recursive: true }).sort();
    const claudeFiles = readdirSync(f.claudeDir).sort();
    assert.throws(() => feature.uninstall(f.options), /could not safely edit.*Nothing was changed/);
    assert.equal(readFileSync(f.file, "utf8"), edited);
    assert.deepEqual(readdirSync(f.claudeDir).sort(), claudeFiles);
    assert.deepEqual(readdirSync(f.dataDir, { recursive: true }).sort(), before);
  });
}

test("updating an existing limits line keeps its unmodified members and later edits", t => {
  const kept = '"precision":9007199254740993, "set":1.0, "s\\u0065t":1e0';
  const original = `{"statusLine":{"type":"command","command":"echo original",${kept}}, "user":1.0}`;
  const f = fixture(t, original);
  assert.equal(limits.install(f.options).installed, true);
  const installed = readFileSync(f.file, "utf8");
  assert.ok(installed.includes(kept));
  const later = installed.replace('"user":1.0', '"user":8e1');
  writeFileSync(f.file, later);
  assert.equal(limits.uninstall(f.options).installed, false);
  assert.equal(readFileSync(f.file, "utf8"), original.replace('"user":1.0', '"user":8e1'));
});

test("adding and removing spend hooks preserves existing and newly added array entries", t => {
  const kept = '{"hooks":[{"type":"command","command":"echo theirs","n":9007199254740993,"n":9007199254740995}]}';
  const more = '{"hooks":[{"type":"command","command":"echo later","n":9007199254740997}]}';
  const original = `{"hooks":{"PostToolUse":[${kept}]}, "theme":1e0}`;
  const f = fixture(t, original);
  assert.equal(warning.install(f.options).installed, true);
  const installed = readFileSync(f.file, "utf8");
  assert.ok(installed.includes(kept));
  const later = installed.replace('],"PostToolUseFailure"', `,${more}],"PostToolUseFailure"`);
  assert.notEqual(later, installed);
  writeFileSync(f.file, later);
  assert.equal(warning.uninstall(f.options).installed, false);
  assert.equal(readFileSync(f.file, "utf8"), original.replace(kept, `${kept},${more}`));
});

test("spend warning refuses ambiguous duplicate hook removal before refreshing the bridge", t => {
  const original = '{"statusLine":{"command":"usage-harbor-statusline old"},"hooks":{' +
    '"PreToolUse":[],"PreToolUse":[{"hooks":[{"type":"command","command":"false # usage-harbor-spend-warning"}]}]}}';
  const f = fixture(t, original);
  assert.throws(() => warning.install(f.options), /could not safely edit.*Nothing was changed/);
  assert.equal(readFileSync(f.file, "utf8"), original);
  assert.deepEqual(readdirSync(f.claudeDir), ["settings.json"]);
  assert.equal(existsSync(f.dataDir), false);
});

test("combined undo leaves both features installed when removing the limits line would expose a duplicate key", t => {
  const f = fixture(t, '{"theme":"dark"}');
  assert.equal(limits.install(f.options).installed, true);
  assert.equal(warning.install(f.options).installed, true);
  const installed = readFileSync(f.file, "utf8");
  const edited = `{"statusLine":{"command":"echo shadow"},${installed.slice(1)}`;
  writeFileSync(f.file, edited);
  const before = readdirSync(f.dataDir, { recursive: true }).sort();
  const backups = readdirSync(f.claudeDir).sort();
  assert.throws(() => warning.uninstallBridge(f.options), /could not safely edit.*Nothing was changed/);
  assert.equal(readFileSync(f.file, "utf8"), edited);
  assert.deepEqual(readdirSync(f.claudeDir).sort(), backups);
  assert.deepEqual(readdirSync(f.dataDir, { recursive: true }).sort(), before);
  assert.equal(warning.status(f.options).installed, true);
  assert.equal(limits.status(f.options).installed, true);
});

test("warning setup leaves a legacy bridge untouched when their combined edit exceeds the read limit", t => {
  const template = '{"statusLine":{"type":"command","command":"usage-harbor-statusline"},"payload":""}';
  const unmanaged = template.replace(limits.MARKER, "x".repeat(limits.MARKER.length));
  // Both fixtures have the same path lengths, so the independently installed hook adds the same number of bytes.
  const control = fixture(t, unmanaged);
  assert.equal(warning.install(control.options).installed, true);
  const hookBytes = readFileSync(control.file).length - Buffer.byteLength(unmanaged);
  const padded = "x".repeat(1048576 - Buffer.byteLength(template) - hookBytes);
  const before = template.replace('"payload":""', `"payload":"${padded}"`);
  const f = fixture(t, before);
  assert.throws(() => warning.install(f.options), /could not safely edit.*Nothing was changed/);
  assert.equal(readFileSync(f.file, "utf8"), before);
  assert.deepEqual(readdirSync(f.claudeDir), ["settings.json"]);
  assert.equal(existsSync(f.dataDir), false);
});

test("relocating an installed limits line preserves the prior settings with a BOM", t => {
  const original = '\uFEFF{\r\n  "statusLine":{"type":"command","command":"echo original","custom":9007199254740993},\r\n  "theme":"dark"\r\n}\r\n';
  const f = fixture(t, original);
  assert.equal(limits.install(f.options).installed, true);
  const moved = { ...f.options, dataDir: join(f.dataDir, "relocated") };
  const refreshed = limits.install(moved);
  assert.equal(refreshed.installed, true);
  assert.equal(refreshed.previous?.command, "echo original");
  assert.equal(limits.uninstall(moved).installed, false);
  assert.deepEqual(readFileSync(f.file), Buffer.from(original));
});

test("limits-line undo uses the BOM backup when its saved state is missing", t => {
  const original = '\uFEFF{"statusLine":{"command":"echo original","type":"command","padding":1.0},"theme":"dark"}';
  const f = fixture(t, original);
  assert.equal(limits.install(f.options).installed, true);
  const dir = join(f.dataDir, "statusline");
  const state = readdirSync(dir).find(name => name.startsWith("state-"));
  assert.ok(state);
  rmSync(join(dir, state));
  assert.equal(limits.uninstall(f.options).installed, false);
  assert.deepEqual(readFileSync(f.file), Buffer.from(original));
});

test("relocating an installed limits line preserves an explicitly null prior value", t => {
  const original = '{"statusLine":null,"theme":"dark"}';
  const f = fixture(t, original);
  assert.equal(limits.install(f.options).installed, true);
  const moved = { ...f.options, dataDir: join(f.dataDir, "relocated") };
  assert.equal(limits.install(moved).installed, true);
  assert.equal(limits.uninstall(moved).installed, false);
  assert.deepEqual(readFileSync(f.file), Buffer.from(original));
});
