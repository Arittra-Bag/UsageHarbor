"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { createErrorLog, createScrub } = require("../desktop/error-log.cjs");

const HOME = "/Users/ann";
const APP = join(__dirname, "..");
function open(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-errors-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const read = name => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : null);
  return { dir, read, log: createErrorLog({ directory: () => dir, version: "9.9.9", home: HOME, ...options }) };
}
const thrown = fn => { try { fn(); } catch (error) { return error; } throw new Error("Nothing was thrown."); };
const lines = text => text.trimEnd().split("\n");

test("one error is one line with the time, version, area, message, frames and an app path", t => {
  const { log, read, dir } = open(t);
  assert.equal(log.file(), null);
  const error = Object.assign(new Error("EACCES: permission denied, open '/Users/ann/Library/Application Support/Usage Harbor/prices.json.next'"), { code: "EACCES" });
  error.stack = `Error: ${error.message}\n    at refresh (${join(APP, "desktop", "main.cjs")}:266:14)\n    at async run (node:internal/x:1:2)\n    at acme (/srv/acme/x.js:1:2)\n    at JSON.parse (<anonymous>)`;
  log.write("prices", error);
  assert.match(read("error.log"), /^\d{4}-\d\d-\d\dT[\d:.]+Z 9\.9\.9 prices: EACCES: permission denied, open '~\/Library\/Application Support\/Usage Harbor\/prices\.json\.next' \| at refresh \(desktop\/main\.cjs:266:14\) \| at node:internal\/x:1:2 \| at \(file\) \| at \(file\)\n$/);
  assert.equal(log.file(), join(dir, "error.log"));
  if (process.platform !== "win32") assert.equal(statSync(log.file()).mode & 0o777, 0o600);
});

test("a path keeps only known app, tool and system names", () => {
  const scrub = createScrub(HOME);
  for (const [path, kept] of [
    ["~/clients/acme-merger/a.jsonl", "~/(folder)/(folder)/(file).jsonl"],
    ["/Users/ann/Library/CloudStorage/OneDrive-AcmeCorp/Clients/Acme Merger/usage.json", "~/Library/CloudStorage/(folder)/(folder)/(folder)/(file).json"],
    ["(server)/.claude/projects/-srv-acme-merger-api/a.jsonl", "(server)/.claude/projects/(folder)/(file).jsonl"],
    ["\\\\corp-fs01\\profiles$\\ann\\AppData\\Roaming\\Usage Harbor\\prices.json.next", "\\\\(folder)\\(folder)\\(folder)\\AppData\\Roaming\\Usage Harbor\\prices.json.next"],
    ["/media/ann/ACME USB/usage-harbor.json", "/media/(folder)/(folder)/(file).json"],
    ["/Users/ann/.claude-acme/projects/x.acme", "~/(folder)/projects/(folder)"],
    ["C:\\Users\\Other Person\\AppData\\Local\\Temp\\acme.sqlite-wal", "C:\\Users\\(folder)\\AppData\\Local\\Temp\\(file).sqlite-wal"],
    ["%2FUsers%2Fann%2Facme%2Fx.json", "~%2F(folder)%2F(file).json"],
    ["/Users/ann/Ann's Acme/settings.json", "~/(folder)/settings.json"],
    ["/Users/ann", "~"],
  ]) {
    assert.equal(scrub(`ENOENT: no such file or directory, open '${path}'`), `ENOENT: no such file or directory, open '${kept}'`);
    if (!path.includes("'")) assert.equal(scrub(`Could not open ${path}`), `Could not open ${kept}`);
  }
  assert.equal(scrub("EXDEV: cross-device link not permitted, rename '/srv/acme/a.json' -> '/srv/Acme Corp/prices.json'"), "EXDEV: (text left out) link not permitted, rename '/srv/(folder)/(file).json' -> '/srv/(folder)/prices.json'");
  // Words after a path with no quotes could be the rest of its name.
  assert.equal(scrub("Could not open /srv/Acme Merger Files"), "Could not open /srv/(folder)");
});

test("SQLite's disk I/O error stays readable and is no way around the path rule", () => {
  const scrub = createScrub(HOME);
  assert.equal(scrub("disk I/O error"), "disk IO error");
  for (const text of ["disk I/O error/Acme", "Acme/disk I/O error", "open '/srv/Acme disk I/O error'", "disk I/Acme error", "disk I/O error Acme/Q3", "Acme disk I/O error"]) {
    assert.doesNotMatch(scrub(text), /IO|Q3|\/Acme|Acme\//, text);
  }
});

test("the home folder goes in every spelling", () => {
  const cases = [
    ["/Users/ann", ["/Users/ann", "/Users/ann/x", "file:///Users/ann/x", "/users/ANN/x", "%2FUsers%2Fann%2Fx", "~/.claude/projects/-Users-ann-work/a.jsonl", "/Users/annabel/x", "//Users//ann//x"], /ann/i],
    ["C:\\Users\\Ann Lee", ["C:\\Users\\Ann Lee\\x", "C:\\\\Users\\\\Ann Lee\\\\x", "c:/users/ann lee/x", "file:///C:/Users/Ann%20Lee/x", "/c/Users/Ann Lee/x", "/mnt/c/Users/Ann Lee/x", "\\\\?\\C:\\Users\\Ann Lee\\x",
      "C%3A%5CUsers%5CAnn%20Lee%5Cx", "C--Users-Ann-Lee-work", "C:\\Users\\ANNLEE~1\\AppData\\Local\\Temp"], /ann|lee/i],
    ["/home/zoë", ["/home/zoë/x", "/home/zoe\u0308/x", "/home/zo%C3%AB/x"], /zo/i],
    ["/srv/people/kim", ["/srv/people/kim/x", "-srv-people-kim-work"], /kim|people/i],
    ["D:\\Profiles\\kim", ["D:\\Profiles\\kim\\x", "d:/profiles/kim", "/mnt/d/Profiles/kim/x"], /kim|profiles/i],
  ];
  for (const [home, texts, secret] of cases) for (const text of texts) {
    for (const quote of ["", "'"]) assert.doesNotMatch(createScrub(home)(`open ${quote}${text}${quote} failed`), secret, text);
  }
  assert.equal(createScrub("/")("open '/etc/hosts'"), "open '/etc/(folder)'");
});

test("emails, user and host pairs, IP addresses, web addresses and server names go", () => {
  const scrub = createScrub(HOME);
  const names = ["deploy@box.corp.example", "Studio", "a.b"];
  for (const text of ["jane.doe+x@mail.example.com", "zoë@exämple.org", "\"jane doe\"@example.com", "jane%40example.com", "root@studio", "root@10.1.2.3", "root@[2001:db8::7]", "root@2001:db8::7",
    "https://jane:hunter2@example.com/x", "https://proxy.example/Acme Corp", "<jane@example.com>", "mailto:jane@example.com", "10.1.2.3:8080", "::1", "::1:8766", "fe80::7%en0", "[2001:db8::7]:443", "::ffff:10.1.2.3",
    "box.corp.example", "BOX.corp.example:22", "deploy@box.corp.example", "/data/remote/deploy_box.corp.example-1a2b3c4d/.claude", "\\data\\remote\\gone-99aabbcc\\x", "studio", "ssh://Studio/", "getaddrinfo ENOTFOUND gone", "getaddrinfo EAI_AGAIN gone.example"]) {
    const done = scrub(`failed for ${text} now`, names);
    assert.doesNotMatch(done, /jane|doe|zoë|exämple|example|root|studio|hunter2|10\.1|db8|::|box|deploy|corp|1a2b|gone|99aa/i, `${text} gave ${done}`);
    assert.match(done, /^failed for /, text);
  }
  assert.equal(scrub("the studio studios", names), "the (server) studios");
  assert.equal(scrub("getaddrinfo ENOTFOUND raw.githubusercontent.com"), "getaddrinfo ENOTFOUND raw.githubusercontent.com");
});

test("a certificate error names no host", () => {
  const scrub = createScrub(HOME);
  for (const text of ["Hostname/IP does not match certificate's altnames: Host: proxy. is not in the cert's altnames: DNS:acme, DNS:merger",
    "Hostname/IP does not match certificate's altnames: Host: proxy. is not cert's CN: acme", "Host: proxy. is not cert's CN: acme merger", "Host: proxy. is not in the cert's altnames: acme"]) {
    assert.doesNotMatch(scrub(text), /proxy|acme|merger/, text);
  }
  assert.match(scrub("Hostname/IP does not match certificate's altnames: Host: proxy."), /does not match certificate's altnames/);
});

test("anything like a key or token goes", () => {
  const scrub = createScrub(HOME);
  for (const text of ["sk-ant-api03-Ab_c-dEfgh", "sk-admin-abcdefghijkl", "sk-ab***xyz", "ghp_abcdefghijklmnop", "github_pat_abcdef", "xoxb-abcdef-ghi", "AKIAABCDEFGHIJKLMNOP", "AIzaSyAbcdefgh", "hf_abcdefgh",
    "fw_abcdefgh", "whsec_abcdefgh", "SG.abcdefgh.defghi-jk", "abc8Q~defGhi.jkl~mno_pqrStu-vwxYz01234", "abc.8Q~def~ghi",
    "eyJhbGciOi.eyJzdWIi.sigsig", "Bearer abcdefghijkl", "Authorization: Digest abc, def=ghi", "Cookie: a=abc; b=def", "api_key=abc", "OPENAI_API_KEY='abc'", "\"token\":\"abc\"", "password: abc def", "secret = abc",
    "https://x.test/p?sig=abc&u=def", "0123456789abcdef0123456789abcdef", "0b9f6c1e-5d2a-4c3b-9e8f-1a2b3c4d5e6f", "aGVsbG8/d29ybGQ+Zm9vYmFy/YmF6cXV4MTIzNDU2/Nzg5MGFiY2Rl=="]) {
    const done = scrub(`failed: ${text}`);
    assert.doesNotMatch(done, /abc|def|sig|0123|9f6c|xyz|SyA|eyJ|aGVs|Zm9v|Nzg5|ghi|Q~/i, `${text} gave ${done}`);
    assert.match(done, /^failed: /);
  }
});

const SECRET = "please fix my divorce letter";
const QUOTING = () => [
  thrown(() => JSON.parse(SECRET)), thrown(() => JSON.parse(`{"a":"b"} "${SECRET}" is not valid JSON, ${SECRET}`)), thrown(() => JSON.parse(`{"role":"user","text": ${SECRET} "x"}`)), thrown(() => JSON.parse(`["x",\n"y" ${SECRET}\n at foo (bar)]`)),
  thrown(() => BigInt(SECRET)), thrown(() => { "a" in SECRET; }), thrown(() => { Object.defineProperty(SECRET, "a", {}).b = 1; }), thrown(() => { SECRET.answer = 1; }), thrown(() => readFileSync({ toString: () => SECRET })), thrown(() => join(1, SECRET)),
  thrown(() => Buffer.from("a", SECRET).x.y), thrown(() => new RegExp(`(${SECRET}`)), thrown(() => readFileSync(`${SECRET}\0`)), thrown(() => new Intl.DateTimeFormat("en", { timeZone: SECRET })), thrown(() => new Map([SECRET])),
  new Error(`Command failed: ssh ${SECRET}\n${SECRET}`), new Error(`Could not read "say "${SECRET}" now"`), new Error(`Could not read "${SECRET}`), new Error(`Could not read \`${SECRET}\` or 'it's my divorce'`), new Error(`The sync failed: ${SECRET}`),
  new Error("x", { cause: thrown(() => JSON.parse(SECRET)) }), { prompt: SECRET }, null, undefined, 7, { get message() { throw new Error(SECRET); } },
  // The import worker hands over text alone.
  thrown(() => JSON.parse(SECRET)).message, thrown(() => JSON.parse(`{"text": ${SECRET}}`)).stack,
];

test("text an error quotes from a file never lands", t => {
  const { log, read } = open(t);
  QUOTING().forEach((error, i) => log.write(`area ${i}`, error));
  // Its stack still opens with the message it had first.
  const reworded = new Error(`x\n    at ${SECRET} (${join(APP, "desktop", "main.cjs")}:1:2)`);
  assert.match(reworded.stack, /divorce/);
  reworded.message = "changed";
  log.write("reworded", reworded);
  assert.ok(lines(read("error.log")).length > 24);
  assert.doesNotMatch(read("error.log"), /please|divorce|letter|"role"/);
  assert.match(read("error.log"), / area 0: Unexpected token \(text left out\) \| at /);
  assert.match(read("error.log"), / reworded: changed/);
});

test("an error nobody caught writes its message only with a system code", t => {
  const { log, read } = open(t);
  QUOTING().concat(SECRET, new Error(SECRET), new Error(`acme ${SECRET}`, { cause: new Error(SECRET) }), Object.assign(new Error(SECRET), { name: "Acme", code: "ACME" }),
    `Error: ${SECRET}\n    at Divorce (/please/letter.js:1:2)\n    at letter (node:fs:1:2)`).forEach((error, i) => log.crash(`crash ${i}`, error));
  assert.doesNotMatch(read("error.log"), /please|divorce|letter|acme/i);
  const at = `\n    at run (${join(APP, "desktop", "main.cjs")}:5:6)`;
  const crash = error => { log.crash("one", error); return lines(read("error.log")).at(-1).replace(/^.*? one: /, ""); };
  assert.equal(crash(`TypeError [ERR_INVALID_ARG_TYPE]: ${SECRET}${at}`), "TypeError ERR_INVALID_ARG_TYPE | at run (desktop/main.cjs:5:6)");
  assert.equal(crash(`Error: ENOENT: no such file or directory, open '/srv/acme/x.json'${at}`), "Error ENOENT: no such file or directory, open '/srv/(folder)/(file).json' | at run (desktop/main.cjs:5:6)");
  assert.equal(crash(`Error: getaddrinfo ENOTFOUND acme${at}`), "Error ENOTFOUND: getaddrinfo ENOTFOUND (text left out) | at run (desktop/main.cjs:5:6)");
  assert.equal(crash("just text"), "Something that is not an error was thrown.");
  assert.equal(crash(42), "Something that is not an error was thrown.");
  // Windows puts its drive in front and turns the slashes.
  assert.match(crash(thrown(() => readFileSync("/srv/acme/x.json"))), /^Error ENOENT: no such file or directory, open '(?:[A-Z]:)?[\\/]srv[\\/]\(folder\)[\\/]\(file\)\.json' \| at /);
  // The same kind of error from another place is not a repeat.
  const before = lines(read("error.log")).length;
  log.crash("two", `TypeError: a${at}`);
  log.crash("two", `TypeError: b${at.replace("5:6", "7:8")}`);
  log.crash("two", `TypeError: c${at.replace("5:6", "7:8")}`);
  assert.equal(lines(read("error.log")).length, before + 2);
});

test("no client name in 1,000 generated paths reaches the file", t => {
  const { log, read } = open(t, { maxBytes: 1e9, servers: () => [{ host: "kim@qzstudio" }] });
  let seed = 185;
  const pick = list => list[(seed = (seed * 1103515245 + 12345) % 2147483648) % list.length];
  const name = () => `qz${pick(["ar", "ov", "el", "um"])}${pick(["bex", "dun", "fil", "mor"])}${pick(["", "ia", "ox"])}`;
  // Every made-up name starts with qz, which no other text here holds.
  const folder = () => pick([() => name(), () => `${name()} ${name()}`, () => `${name()}-${name()}`, () => `OneDrive-${name()}`, () => `-srv-${name()}-api`, () => `${name()}'s ${name()}`, () => `.${name()}`, () => `${name()}.json files`,
    () => `${name()}$`, () => encodeURIComponent(`${name()} ${name()}`), () => `${name()} (${name()}, 2026)`, () => `Ünï ${name()}`, () => name().toUpperCase(), () => `.claude-${name()}`, () => `${name()}@${name()}.com`])();
  const file = () => `${folder()}${pick(["", ".json", ".jsonl", ".sqlite-wal", ".json.next", `.${name()}`, " copy.txt"])}`;
  const start = ["/Users/ann/", "~/clients/", "/Users/ann/Library/CloudStorage/", "(server)/.claude/projects/", "\\\\qzcorp-fs01\\qzprofiles$\\", "/media/qzann/", "C:\\Users\\qzann\\AppData\\Roaming\\", "file:///Volumes/", "%2Fsrv%2F", "/mnt/c/", "\\\\?\\D:\\", "clients/", "/data/remote/"];
  const say = [p => `ENOENT: no such file or directory, open '${p}'`, p => `EXDEV: cross-device link not permitted, rename '${p}' -> '${p}'`, p => `Could not read ${p}`, p => `Reading "${p}" failed`, p => `${p}: permission denied`,
    p => `Command failed: cp ${p}`, p => `(${p})`, p => `The folder \`${p}\` and '${p}' are gone`, p => `spawn ${p} ENOENT`];
  for (let i = 0; i < 1000; i++) {
    const from = pick(start);
    const slash = from.includes("\\") ? "\\" : from.includes("%2F") ? "%2F" : "/";
    const text = pick(say)([from + folder(), ...Array.from({ length: seed % 4 }, folder), file()].join(slash));
    const error = Object.assign(new Error(text, i % 5 ? {} : { cause: new Error(text) }), i % 3 ? {} : { code: "ENOENT" });
    error.stack = `Error: ${text}\n    at ${name()} (${from}${folder()}${slash}${file()}:1:2)\n    at ${from}${folder()}:3:4`;
    log.write(`write ${i}`, error);
    log.write(`text ${i}`, text);
    log.crash(`crash ${i}`, error);
    log.crash(`warning ${i}`, error.stack);
  }
  assert.equal(lines(read("error.log")).length, 4000);
  assert.deepEqual(lines(read("error.log")).filter(line => /qz/i.test(line)).slice(0, 5), []);
});

test("size and time stay bounded whatever an error holds", t => {
  const { log, read } = open(t);
  const huge = 600 * 1024;
  const fill = text => text.repeat(Math.ceil(huge / text.length));
  const started = performance.now();
  for (const unit of ["y", "token-", "/", "a/", "\\", "%2F", "'", "\"", "' -> '", " ", "\n", "\n    at x", ".", "a.", ".json", "(", "a@", ":", "1.", "https://", "~", "-", "é", "key=", "Users/"]) {
    const error = new Error(fill(unit));
    log.write(unit, error);
    log.crash(unit, error);
    error.message = "short";
    error.stack = `Error: short\n    at ${fill(unit)}\n    at ${fill(unit)} (${join(APP, "desktop", "main.cjs")}:1:2)`;
    log.write(`frame ${unit}`, error);
    log.crash(`frame ${unit}`, error);
    log.crash(`text ${unit}`, error.stack);
  }
  assert.ok(performance.now() - started < 5000, `${performance.now() - started} ms`);
  for (const name of ["error.log", "error.old.log"]) if (read(name)) assert.ok(Buffer.byteLength(read(name)) <= 256 * 1024);
  for (const line of lines(read("error.log"))) assert.ok(line.length < 32 * 1024);
  // The end of a long message is cut before it is read, and what a cut leaves open counts as quoted.
  log.write("cut", new Error(`Could not read 'x' or 'please ${"fix ".repeat(2000)}'`));
  assert.doesNotMatch(read("error.log"), /please|fix/);
});

test("a message cannot start a line of its own", t => {
  const { log, read } = open(t);
  log.write("c", new Error("one\r\n2026-01-01T00:00:00.000Z forged\u2028line\x1b[31m"));
  assert.equal(lines(read("error.log")).length, 1);
  assert.doesNotMatch(read("error.log").trimEnd(), /[\r\n\x1b\u2028]/);
});

test("the server list is read at each write, with a name that is not saved yet", t => {
  let servers = [];
  const { log, read } = open(t, { servers: () => servers });
  servers = [{ id: "studio-1a2b3c4d", host: "ann@studio" }];
  log.write("a", new Error("studio and garage and studio-1a2b3c4d"), ["garage"]);
  assert.match(read("error.log"), / a: \(server\) and \(server\) and \(text left out\)/);
});

test("a repeat is skipped for its area only, and the size cap keeps one older file", t => {
  const { dir, log, read } = open(t, { maxBytes: 1000 });
  for (let i = 0; i < 5; i++) log.write("prices", "fetch failed");
  log.write("update", "fetch failed");
  assert.equal(lines(read("error.log")).length, 2);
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

test("the app is told once when the log comes into being, and what it does then cannot start a loop", t => {
  let told = 0;
  const { dir, log, read } = open(t, { onCreate: () => { told++; log.write("update", "an error of its own"); throw new Error("no window"); } });
  log.write("prices", "fetch failed");
  assert.deepEqual([told, lines(read("error.log")).length], [1, 2]);
  log.write("prices", "failed again");
  assert.equal(told, 1);
  log.remove();
  log.crash("uncaught error", new TypeError("x"));
  assert.equal(told, 2);
  // Nothing written, nothing to tell.
  log.remove();
  mkdirSync(join(dir, "error.log"));
  log.write("prices", "fetch failed");
  assert.equal(told, 2);
});

test("a line cut off by a full disk does not swallow the next one", t => {
  const { dir, log, read } = open(t);
  writeFileSync(join(dir, "error.log"), "2026-01-01 cut o");
  log.write("prices", "fetch failed");
  log.write("update", "fetch failed");
  assert.match(read("error.log"), /^2026-01-01 cut o\n\S+ 9\.9\.9 prices: fetch failed\n\S+ 9\.9\.9 update: fetch failed\n$/);
});

test("only a regular file is written, and one file that cannot be deleted does not keep the other", { skip: process.platform === "win32" }, t => {
  const { dir, log, read } = open(t);
  writeFileSync(join(dir, "target"), "mine");
  symlinkSync(join(dir, "target"), join(dir, "error.log"));
  log.write("prices", "fetch failed");
  assert.equal(read("target"), "mine");
  assert.equal(log.file(), null);
  log.remove();
  assert.equal(read("target"), "mine");
  spawnSync("mkfifo", [join(dir, "error.log")]);
  // A pipe with no reader would hold the app up for good.
  log.write("prices", "fetch failed");
  assert.equal(log.file(), null);
  log.remove();
  mkdirSync(join(dir, "error.log"));
  writeFileSync(join(dir, "error.old.log"), "old\n");
  assert.throws(() => log.remove(), /^Error: The error log could not be deleted\./);
  assert.equal(read("error.old.log"), null);
});

test("a folder that cannot be written never stops the app", t => {
  const { dir } = open(t);
  writeFileSync(join(dir, "file"), "");
  mkdirSync(join(dir, "taken", "error.log"), { recursive: true });
  for (const directory of [() => join(dir, "file"), () => join(dir, "missing"), () => join(dir, "taken"), () => { throw new Error("no folder yet"); }]) {
    const log = createErrorLog({ directory, version: "9.9.9", home: HOME });
    log.write("prices", new Error("fetch failed"));
    log.crash("uncaught error", new Error("fetch failed"));
  }
});

test("errors nobody caught are recorded and the process ends or carries on as before", t => {
  const { dir, read } = open(t);
  // The two listeners as main.cjs has them, in a process that treats rejections as Electron does.
  const main = readFileSync(join(APP, "desktop", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const listeners = main.slice(main.indexOf('  if (!process.listenerCount("uncaughtExceptionMonitor"))'), main.indexOf("  app.whenReady().then(initialize)"));
  assert.ok(listeners.includes("process.on("));
  const start = `const errorLog = require(${JSON.stringify(require.resolve("../desktop/error-log.cjs"))}).createErrorLog({ directory: () => ${JSON.stringify(dir)}, version: "9.9.9" });`;
  const run = (body, watch) => spawnSync(process.execPath, ["--unhandled-rejections=warn-with-error-code", "-e", `${watch ? start + listeners : ""}\n${body}`], { encoding: "utf8" });
  const same = body => {
    const [plain, watched] = [run(body, false), run(body, true)].map(({ status, stdout, stderr }) => ({ status, stdout, stderr: stderr.replace(/node:\d+|\[eval\][^\s)]*/g, "") }));
    assert.deepEqual([watched.status, watched.stdout], [plain.status, plain.stdout]);
    return [plain.stderr, watched.stderr];
  };
  const rejected = same('Promise.reject(new TypeError("rejected one")); setTimeout(() => console.log("still running"), 50);');
  assert.equal(rejected[0], rejected[1]);
  assert.match(rejected[1], /rejected one/);
  same('Promise.reject("only text"); setTimeout(() => {}, 50);');
  assert.match(same('setTimeout(() => { throw new Error("thrown one"); }, 5);')[1], /thrown one/);
  const [first, second, third] = lines(read("error.log"));
  assert.match(first, / uncaught promise: TypeError \| at \(file\)/);
  assert.match(second, / uncaught promise: Something that is not an error was thrown\.$/);
  assert.match(third, / uncaught error: Error \| at \(file\)/);
});
