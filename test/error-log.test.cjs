"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { createErrorLog, createScrub } = require("../desktop/error-log.cjs");

const HOME = "/Users/ann";
function open(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-errors-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const read = name => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : null);
  return { dir, read, log: createErrorLog({ directory: () => dir, version: "9.9.9", home: HOME, ...options }) };
}
const thrown = fn => { try { fn(); } catch (error) { return error; } throw new Error("Nothing was thrown."); };

test("one error is one line with the time, version, area, message and scrubbed frames", t => {
  const { log, read, dir } = open(t);
  assert.equal(log.file(), null);
  const error = new Error("EACCES: permission denied, open '/Users/ann/Library/prices.json.next'\nsecond line");
  error.stack = `Error: ${error.message}\n    at refresh (/Users/ann/app/desktop/main.cjs:266:14)\n    at async run (node:internal/x:1:2)`;
  log.write("prices", error);
  assert.match(read("error.log"), /^\d{4}-\d\d-\d\dT[\d:.]+Z 9\.9\.9 prices: EACCES: permission denied, open '~\/Library\/prices\.json\.next' second line \| at refresh \(~\/app\/desktop\/main\.cjs:266:14\) \| at async run \(node:internal\/x:1:2\)\n$/);
  assert.equal(log.file(), join(dir, "error.log"));
  if (process.platform !== "win32") assert.equal(statSync(log.file()).mode & 0o777, 0o600);
});

test("the home folder goes in every spelling", () => {
  const cases = [
    ["/Users/ann", ["/Users/ann", "/Users/ann/x", "'/Users/ann/x'", "file:///Users/ann/x", "/users/ANN/x", "%2FUsers%2Fann%2Fx", "~/.claude/projects/-Users-ann-work/a.jsonl", "/Users/annabel/x", "//Users//ann//x"], /ann|users/i],
    ["C:\\Users\\Ann Lee", ["C:\\Users\\Ann Lee\\x", "C:\\\\Users\\\\Ann Lee\\\\x", "c:/users/ann lee/x", "file:///C:/Users/Ann%20Lee/x", "/c/Users/Ann Lee/x", "/mnt/c/Users/Ann Lee/x", "\\\\?\\C:\\Users\\Ann Lee\\x",
      "C%3A%5CUsers%5CAnn%20Lee%5Cx", "C--Users-Ann-Lee-work", "C:\\Users\\ANNLEE~1\\AppData\\Local\\Temp", "C:\\Users\\Other Person\\x"], /ann|lee|users|other|person/i],
    ["/home/zoë", ["/home/zoë/x", "/home/zoe\u0308/x", "/home/zo%C3%AB/x"], /zo|home/i],
    ["/srv/people/kim", ["/srv/people/kim/x", "-srv-people-kim-work"], /kim|people/i],
    ["D:\\Profiles\\kim", ["D:\\Profiles\\kim\\x", "d:/profiles/kim", "/mnt/d/Profiles/kim/x"], /kim|profiles/i],
  ];
  for (const [home, texts, secret] of cases) {
    const scrub = createScrub(home);
    for (const text of texts) {
      const done = scrub(`open ${text} failed`);
      assert.doesNotMatch(done, secret, text);
      assert.match(done, /~/, text);
      assert.match(done, /failed$/, text);
    }
  }
  assert.equal(createScrub("/")("open /etc/hosts"), "open /etc/hosts");
});

test("emails, user and host pairs, IP addresses and server names go", () => {
  const scrub = createScrub(HOME);
  const names = ["deploy@box.corp.example", "deploy_box.corp.example-1a2b3c4d", "Studio", "a.b"];
  for (const text of ["jane.doe+x@mail.example.com", "zoë@exämple.org", "\"jane doe\"@example.com", "jane%40example.com", "root@studio", "root@10.1.2.3", "root@[2001:db8::7]", "root@2001:db8::7",
    "https://jane:hunter2@example.com/x", "<jane@example.com>", "mailto:jane@example.com", "10.1.2.3:8080", "::1", "::1:8766", "fe80::7%en0", "[2001:db8::7]:443", "2001:0db8:0:0:0:0:0:7:443", "::ffff:10.1.2.3", "2001:db8::7.",
    "box.corp.example", "BOX.corp.example:22", "deploy@box.corp.example", "/data/remote/deploy_box.corp.example-1a2b3c4d/.claude", "\\data\\remote\\gone-99aabbcc\\x", "studio", "ssh://Studio/"]) {
    const done = scrub(`failed for ${text} now`, names);
    assert.doesNotMatch(done, /jane|doe|zoë|exämple|example|root|studio|hunter2|10\.1|db8|::|box|deploy|corp|1a2b|gone|99aa/i, `${text} gave ${done}`);
    assert.match(done, /^failed for .* now$/, text);
  }
  // A dot in a name is a dot, a short name goes only as a whole word, and times, positions and versions stay.
  assert.equal(scrub("axb a.b studios at 12:34:56 main.cjs:266:14 v2.4.0 std::x", names), "axb (server) studios at 12:34:56 main.cjs:266:14 v2.4.0 std::x");
});

test("anything like a key or token goes", () => {
  const scrub = createScrub(HOME);
  for (const text of ["sk-ant-api03-Ab_c-dEfgh", "sk-admin-abcdefghijkl", "sk-ab***xyz", "ghp_abcdefghijklmnop", "github_pat_abcdef", "xoxb-abcdef-ghi", "AKIAABCDEFGHIJKLMNOP", "AIzaSyAbcdefgh", "hf_abcdefgh",
    "eyJhbGciOi.eyJzdWIi.sigsig", "Bearer abcdefghijkl", "Authorization: Digest abc, def=ghi", "Cookie: a=abc; b=def", "api_key=abc", "OPENAI_API_KEY='abc'", "\"token\":\"abc\"", "password: abc",
    "https://x.test/p?sig=abc&u=def", "0123456789abcdef0123456789abcdef", "0b9f6c1e-5d2a-4c3b-9e8f-1a2b3c4d5e6f", "aGVsbG8/d29ybGQ+Zm9vYmFy/YmF6cXV4MTIzNDU2/Nzg5MGFiY2Rl=="]) {
    const done = scrub(`failed: ${text}`);
    const secrets = /abc|def|sig(?!=)|0123|9f6c|xyz|SyA|eyJ|aGVs|Zm9v|Nzg5/i;
    assert.doesNotMatch(done.replace("api_key", "").replace("API_KEY", ""), secrets, `${text} gave ${done}`);
    assert.match(done, /^failed: /);
  }
});

test("text an error quotes from a file never lands", t => {
  const { log, read } = open(t);
  const secret = "please fix my divorce letter";
  // Its stack still opens with the message it had first.
  const reworded = new Error(`x\n    at ${secret} (file:1:2)`);
  assert.match(reworded.stack, /divorce/);
  reworded.message = "changed";
  const errors = [
    thrown(() => JSON.parse(`${secret}`)), thrown(() => JSON.parse(`{"a":"b"} "${secret}" is not valid JSON, ${secret}`)), thrown(() => JSON.parse(`{"role":"user","text": ${secret} "x"}`)), thrown(() => JSON.parse(`["x",\n"y" ${secret}\n at foo (bar)]`)),
    thrown(() => BigInt(secret)), thrown(() => { "a" in secret; }), thrown(() => { Object.defineProperty(secret, "a", {}).b = 1; }), thrown(() => { secret.answer = 1; }), thrown(() => readFileSync({ toString: () => secret })), thrown(() => join(1, secret)),
    thrown(() => Buffer.from("a", secret).x.y), thrown(() => new RegExp(`(${secret}`)), thrown(() => readFileSync(`${secret}\0`)), thrown(() => new Intl.DateTimeFormat("en", { timeZone: secret })),
    new Error(`Could not read "say "${secret}" now"`), new Error(`Could not read "${secret}`), new Error(`Could not read \`${secret}\` or 'it's my divorce'`), new Error(`The sync failed: ${secret}`),
    new Error("x", { cause: thrown(() => JSON.parse(secret)) }), reworded, { prompt: secret }, null, undefined, 7,
    { get message() { throw new Error(secret); } },
    // The import worker hands over text alone.
    thrown(() => JSON.parse(secret)).message, thrown(() => JSON.parse(`{"text": ${secret}}`)).stack,
  ];
  errors.forEach((error, i) => log.write(`area ${i}`, error));
  const text = read("error.log");
  assert.ok(text.split("\n").length > 20);
  assert.doesNotMatch(text, /please|divorce|letter|"role"/);
  assert.match(text, /area 0: Text that is not valid JSON \| at JSON\.parse \(<anonymous>\) \| at /);
  assert.match(text, /area 19: changed\n/);
});

test("a message that opens like a stack, or a huge one, does not get past the scrub", t => {
  const { log, read } = open(t);
  log.write("a", new Error("bad\n    at ann@example.com (/Users/ann/x:1:2)"));
  log.write("b", new Error("y".repeat(5000)));
  log.write("c", new Error("one\r\n2026-01-01T00:00:00.000Z forged\u2028line\x1b[31m"));
  const lines = read("error.log").trimEnd().split("\n");
  assert.equal(lines.length, 3);
  assert.doesNotMatch(lines.join(""), /ann|example|yyy|[\r\x1b\u2028]/);
  assert.match(lines[1], / b: \(message too long, left out\)/);
});

test("the server list is read at each write, with a name that is not saved yet", t => {
  let servers = [];
  const { log, read } = open(t, { servers: () => servers });
  servers = [{ id: "studio-1a2b3c4d", host: "ann@studio" }];
  log.write("a", new Error("studio and garage and studio-1a2b3c4d"), ["garage"]);
  assert.match(read("error.log"), / a: \(server\) and \(server\) and \(server\)/);
});

test("a repeat is skipped for its area only, and the size cap keeps one older file", t => {
  const { dir, log, read } = open(t, { maxBytes: 1000 });
  for (let i = 0; i < 5; i++) log.write("prices", "fetch failed");
  log.write("update", "fetch failed");
  assert.equal(read("error.log").trimEnd().split("\n").length, 2);
  for (let i = 0; i < 100; i++) log.write("prices", `failed ${i}`);
  assert.ok(Buffer.byteLength(read("error.log")) <= 1000 && Buffer.byteLength(read("error.old.log")) <= 1000);
  assert.match(read("error.log"), /failed 99\n$/);
  assert.doesNotMatch(read("error.old.log"), /failed 1\n/);
  // An older file on its own still counts as a log.
  rmSync(join(dir, "error.log"));
  assert.equal(log.file(), join(dir, "error.old.log"));
  log.write("prices", "one more");
  log.remove();
  assert.deepEqual([read("error.log"), read("error.old.log"), log.file()], [null, null, null]);
  // After a delete the same error is news again.
  log.write("prices", "one more");
  assert.match(read("error.log"), /one more/);
});

test("a folder that cannot be written never stops the app", t => {
  const { dir } = open(t);
  writeFileSync(join(dir, "file"), "");
  mkdirSync(join(dir, "taken", "error.log"), { recursive: true });
  for (const directory of [() => join(dir, "file"), () => join(dir, "missing"), () => join(dir, "taken"), () => { throw new Error("no folder yet"); }]) {
    createErrorLog({ directory, version: "9.9.9", home: HOME }).write("prices", new Error("fetch failed"));
  }
});

test("errors nobody caught are recorded and the process ends or carries on as before", t => {
  const { dir, read } = open(t);
  // The two listeners as main.cjs has them, in a process that treats rejections as Electron does.
  const main = readFileSync(join(__dirname, "../desktop/main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const listeners = main.slice(main.indexOf('  process.on("uncaughtExceptionMonitor"'), main.indexOf("  app.whenReady().then(initialize)"));
  const start = `const errorLog = require(${JSON.stringify(require.resolve("../desktop/error-log.cjs"))}).createErrorLog({ directory: () => ${JSON.stringify(dir)}, version: "9.9.9" });`;
  const run = (body, watch) => spawnSync(process.execPath, ["--unhandled-rejections=warn-with-error-code", "-e", `${watch ? start + listeners : ""}\n${body}`], { encoding: "utf8" });
  const same = body => {
    const [plain, watched] = [run(body, false), run(body, true)].map(({ status, stdout, stderr }) => ({ status, stdout, stderr: stderr.replace(/node:\d+|\[eval\][^\s)]*/g, "") }));
    assert.deepEqual([watched.status, watched.stdout], [plain.status, plain.stdout]);
    return [plain.stderr, watched.stderr];
  };
  const rejected = same('Promise.reject(new Error("rejected one")); setTimeout(() => console.log("still running"), 50);');
  assert.equal(rejected[0], rejected[1]);
  assert.match(rejected[1], /rejected one/);
  assert.match(same('setTimeout(() => { throw new Error("thrown one"); }, 5);')[1], /thrown one/);
  const lines = read("error.log").trimEnd().split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0], / uncaught promise: Error: rejected one \| at /);
  assert.match(lines[1], / uncaught error: thrown one \| at /);
});
