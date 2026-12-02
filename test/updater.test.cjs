"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, chmodSync, readdirSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const updater = require("../desktop/updater.cjs");

const DOWNLOADS = "https://github.com/Arittra-Bag/UsageHarbor/releases/download/";
const sha = data => createHash("sha256").update(data).digest("hex");
const temp = t => {
  const dir = mkdtempSync(path.join(tmpdir(), "uh-updater-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("only a packaged Mac app in a folder it can write to, or the Windows installer copy, replaces itself", () => {
  const mac = execPath => updater.inPlace({ platform: "darwin", isPackaged: true, execPath, writable: () => true });
  assert.deepEqual(mac("/Applications/Usage Harbor.app/Contents/MacOS/Usage Harbor"), { kind: "mac", bundle: "/Applications/Usage Harbor.app" });
  assert.deepEqual(mac("/Users/me/Applications/Usage Harbor.app/Contents/MacOS/Usage Harbor"),
    { kind: "mac", bundle: "/Users/me/Applications/Usage Harbor.app" });
  // Run from the disk image, from App Translocation's read-only copy or under another name: no folder of its own.
  assert.equal(mac("/Volumes/Install Usage Harbor 2.1.0/Usage Harbor.app/Contents/MacOS/Usage Harbor"), null);
  assert.equal(mac("/private/var/folders/x/AppTranslocation/1234/d/Usage Harbor.app/Contents/MacOS/Usage Harbor"), null);
  assert.equal(mac("/Applications/Harbor Copy.app/Contents/MacOS/Usage Harbor"), null);
  assert.equal(updater.inPlace({ platform: "darwin", isPackaged: true, execPath: "/Applications/Usage Harbor.app/Contents/MacOS/Usage Harbor",
    writable: () => false }), null);
  assert.deepEqual(updater.inPlace({ platform: "win32", isPackaged: true, execPath: "C:\\x\\Usage Harbor.exe" }), { kind: "nsis" });
  // A Store copy updates through the Store, Linux needs sudo apt-get, and a copy run from source has nothing to replace.
  assert.equal(updater.inPlace({ platform: "win32", isPackaged: true, windowsStore: true }), null);
  assert.equal(updater.inPlace({ platform: "linux", isPackaged: true, execPath: "/opt/Usage Harbor/usage-harbor" }), null);
  assert.equal(updater.inPlace({ platform: "win32", isPackaged: false }), null);
});

test("checksums are read in text and binary mode, with Windows line ends", () => {
  const a = "a".repeat(64), b = "B".repeat(64);
  const sums = updater.parseSums(`${a}  UsageHarbor-2.1.0-macOS-arm64.dmg\r\n${b} *UsageHarbor-2.1.0-Windows-x64.exe\n\nnot a line\n`);
  assert.deepEqual([...sums], [["UsageHarbor-2.1.0-macOS-arm64.dmg", a], ["UsageHarbor-2.1.0-Windows-x64.exe", "b".repeat(64)]]);
});

test("the installer and its checksums must come from the release on offer", () => {
  const base = `${DOWNLOADS}v2.1.0/`;
  const ok = { version: "2.1.0", download: base + "UsageHarbor-2.1.0-macOS-arm64.dmg", sums: base + "SHA256SUMS.txt" };
  assert.equal(updater.releaseFiles(ok).name, "UsageHarbor-2.1.0-macOS-arm64.dmg");
  for (const bad of [{ ...ok, version: "2.1.1" }, { ...ok, sums: `${DOWNLOADS}v2.0.1/SHA256SUMS.txt` },
    { ...ok, download: "https://example.com/UsageHarbor-2.1.0-macOS-arm64.dmg" }, { ...ok, download: base + "../v1/UsageHarbor.dmg" },
    { ...ok, download: base + "UsageHarbor-2.1.0-Ubuntu-amd64.deb" }, { ...ok, sums: undefined }]) {
    assert.throws(() => updater.releaseFiles(bad), /not where Usage Harbor expects them/);
  }
});

test("a download is kept only when its checksum matches the release's SHA256SUMS.txt", async t => {
  const dir = temp(t);
  const base = `${DOWNLOADS}v2.1.0/`;
  const name = "UsageHarbor-2.1.0-Windows-x64.exe";
  const release = { version: "2.1.0", download: base + name, sums: base + "SHA256SUMS.txt" };
  const installer = Buffer.from("installer bytes");
  const github = (files, asked = []) => async url => {
    asked.push(url);
    const body = files[url];
    return body === undefined ? new Response("missing", { status: 404 }) : new Response(body, { headers: { "content-length": String(Buffer.byteLength(body)) } });
  };
  const asked = [];
  const shares = [];
  const file = await updater.fetchVerified(release, dir, { fetch: github({ [release.sums]: `${sha(installer)}  ${name}\n`, [release.download]: installer }, asked),
    progress: share => shares.push(share) });
  assert.equal(file, path.join(dir, name));
  assert.deepEqual(readFileSync(file), installer);
  assert.deepEqual(asked, [release.sums, release.download]);
  assert.equal(shares.at(-1), 1);
  rmSync(file);

  await assert.rejects(updater.fetchVerified(release, dir, { fetch: github({ [release.sums]: `${"0".repeat(64)}  ${name}\n`, [release.download]: installer }) }),
    /does not match SHA256SUMS.txt\. Nothing was installed/);
  assert.deepEqual(readdirSync(dir), [], "A file that fails the check is deleted.");
  await assert.rejects(updater.fetchVerified(release, dir, { fetch: github({ [release.sums]: `${sha(installer)}  other.exe\n` }) }), /is not listed in SHA256SUMS/);
  await assert.rejects(updater.fetchVerified(release, dir, { fetch: github({}) }), /GitHub answered 404 for SHA256SUMS.txt/);
  await assert.rejects(updater.download(release.download, path.join(dir, "big"), { fetch: github({ [release.download]: installer }), max: 4 }),
    /larger than any Usage Harbor installer/);
});

// Lays out an installed app, a staged new one, the temp folder with the swap script and a stand-in for open that
// records what the swap opens, so no real app starts.
function swapFolders(t) {
  const root = temp(t);
  const apps = path.join(root, "Applications");
  const app = path.join(apps, updater.BUNDLE);
  const stage = path.join(apps, "." + updater.PREFIX + "abc");
  const tmp = path.join(root, updater.PREFIX + "def");
  for (const [dir, mark] of [[app, "old"], [path.join(stage, updater.BUNDLE), "new"]]) {
    mkdirSync(path.join(dir, "Contents"), { recursive: true });
    writeFileSync(path.join(dir, "Contents", "mark"), mark);
  }
  mkdirSync(tmp);
  writeFileSync(path.join(tmp, "swap.sh"), updater.SWAP);
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "open"), `#!/bin/sh\nprintf '%s' "$1" > "${path.join(root, "opened")}"\n`);
  chmodSync(path.join(bin, "open"), 0o755);
  const failed = path.join(root, updater.FAILED);
  const run = pid => spawn("/bin/sh", [path.join(tmp, "swap.sh"), String(pid), stage, app, tmp, failed],
    { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  return { root, apps, app, stage, tmp, failed, run };
}

test("after the app quits, the swap puts the new app in place, opens it and leaves nothing behind", { skip: process.platform === "win32" }, async t => {
  const { root, app, stage, tmp, failed, run } = swapFolders(t);
  // The running app stands in as a process that quits a moment later. The swap must wait for it.
  const running = spawn("sleep", ["1"]);
  const swap = run(running.pid);
  await new Promise(done => setTimeout(done, 300));
  assert.equal(readFileSync(path.join(app, "Contents", "mark"), "utf8"), "old", "Nothing moves while the app runs.");
  const code = await new Promise(done => swap.on("exit", done));
  assert.equal(code, 0);
  assert.equal(readFileSync(path.join(app, "Contents", "mark"), "utf8"), "new");
  assert.equal(readFileSync(path.join(root, "opened"), "utf8"), app);
  assert.ok(!existsSync(stage) && !existsSync(tmp), "The staging and temp folders are gone, the old app with them.");
  assert.ok(!existsSync(failed));
});

test("when the old app cannot be moved, it stays, opens again and the next start is told", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async t => {
  const { root, apps, app, failed, run } = swapFolders(t);
  // A folder the swap cannot change stands in for macOS refusing it under App Management.
  chmodSync(apps, 0o555);
  try {
    const code = await new Promise(done => run(999999).on("exit", done));
    assert.equal(code, 0);
    assert.equal(readFileSync(path.join(app, "Contents", "mark"), "utf8"), "old");
    assert.equal(readFileSync(path.join(root, "opened"), "utf8"), app);
    assert.ok(existsSync(failed), "The next start learns that the update did not finish.");
  } finally {
    chmodSync(apps, 0o755);
  }
});

test("the swap refuses folders this update did not make", { skip: process.platform === "win32" }, async t => {
  const root = temp(t);
  const victim = path.join(root, "Documents");
  mkdirSync(victim);
  writeFileSync(path.join(root, "swap.sh"), updater.SWAP);
  const code = await new Promise(done => spawn("/bin/sh", [path.join(root, "swap.sh"), "1", victim, path.join(root, updater.BUNDLE), victim,
    path.join(root, updater.FAILED)]).on("exit", done));
  assert.equal(code, 1);
  assert.ok(existsSync(victim));
});

test("leftovers of an earlier update go once they are an hour old, but never a folder the app runs from", async t => {
  const root = temp(t);
  const now = Date.now();
  const make = (name, age) => {
    const dir = path.join(root, name);
    mkdirSync(path.join(dir, "inside"), { recursive: true });
    utimesSync(dir, (now - age) / 1000, (now - age) / 1000);
    return dir;
  };
  const old = make(updater.PREFIX + "old", 2 * 3600000);
  const staged = make("." + updater.PREFIX + "staged", 2 * 3600000);
  const young = make(updater.PREFIX + "young", 60000);
  const holding = make("." + updater.PREFIX + "holding", 2 * 3600000);
  const other = make("something-else", 2 * 3600000);
  await updater.sweep([root, path.join(root, "missing")], path.join(holding, "old", updater.BUNDLE, "Contents", "MacOS", "Usage Harbor"), now);
  assert.deepEqual([old, staged, young, holding, other].map(existsSync), [false, false, true, true, true]);
});

test("from a real disk image, the hand-over stages the new app, swaps it in after the app quits and opens it", { skip: process.platform !== "darwin" }, async t => {
  const root = temp(t);
  const image = (id, label) => {
    const source = path.join(root, `src-${label}`);
    const contents = path.join(source, updater.BUNDLE, "Contents");
    mkdirSync(contents, { recursive: true });
    writeFileSync(path.join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>
`);
    writeFileSync(path.join(contents, "mark"), label);
    const dmg = path.join(root, `${label}.dmg`);
    execFileSync("hdiutil", ["create", "-quiet", "-fs", "HFS+", "-srcfolder", source, "-volname", label, "-format", "UDZO", dmg]);
    return dmg;
  };
  const apps = path.join(root, "Applications");
  const bundle = path.join(apps, updater.BUNDLE);
  mkdirSync(path.join(bundle, "Contents"), { recursive: true });
  writeFileSync(path.join(bundle, "Contents", "mark"), "old");
  const failed = path.join(root, updater.FAILED);

  // An image whose app is not Usage Harbor installs nothing and leaves no staging folder.
  const refused = path.join(root, updater.PREFIX + "refused");
  mkdirSync(refused);
  await assert.rejects(updater.handOver({ kind: "mac", bundle }, image("com.example.other", "other"), refused, 1, failed), /holds no Usage Harbor\.app/);
  assert.deepEqual(readdirSync(apps), [updater.BUNDLE]);

  // The real one: the swap runs detached, as after the app quits, with a stand-in for open on PATH.
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "open"), `#!/bin/sh\nprintf '%s' "$1" > "${path.join(root, "opened")}"\n`);
  chmodSync(path.join(bin, "open"), 0o755);
  const work = path.join(root, updater.PREFIX + "work");
  mkdirSync(work);
  const quit = spawn("true");
  await new Promise(done => quit.on("exit", done));
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}:${PATH}`;
  try {
    await updater.handOver({ kind: "mac", bundle }, image("com.usageharbor.desktop", "new"), work, quit.pid, failed);
  } finally {
    process.env.PATH = PATH;
  }
  for (let i = 0; i < 80 && !(existsSync(path.join(root, "opened")) && !existsSync(work)); i++) await new Promise(done => setTimeout(done, 250));
  assert.equal(readFileSync(path.join(root, "opened"), "utf8"), bundle);
  assert.equal(readFileSync(path.join(bundle, "Contents", "mark"), "utf8"), "new");
  assert.deepEqual(readdirSync(apps), [updater.BUNDLE], "No staging folder or old copy is left.");
  assert.ok(!existsSync(work) && !existsSync(failed));
});

test("an installer the system will not start fails the hand-over, so the app does not quit for nothing", async t => {
  const root = temp(t);
  // Removed after its checksum passed, as an antivirus can: the hand-over must say so instead of returning.
  await assert.rejects(updater.handOver({ kind: "nsis" }, path.join(root, "UsageHarbor-9.9.9-Windows-x64.exe"), root, 1, path.join(root, updater.FAILED)),
    { code: "ENOENT" });
});

test("a signal between the swap's two moves never leaves the folder without an app", { skip: process.platform === "win32" }, async t => {
  const { root, app, stage, failed, run } = swapFolders(t);
  // A stand-in for mv that lets the old app move aside, then has the swap signalled before the new app is moved in.
  writeFileSync(path.join(root, "bin", "mv"), `#!/bin/sh\ncase "$1" in "${stage}/${updater.BUNDLE}") kill -TERM "$PPID"; sleep 0.3; exit 1 ;; esac\nexec /bin/mv "$@"\n`);
  chmodSync(path.join(root, "bin", "mv"), 0o755);
  await new Promise(done => run(999999).on("exit", done));
  assert.equal(readFileSync(path.join(app, "Contents", "mark"), "utf8"), "old");
  assert.equal(readFileSync(path.join(root, "opened"), "utf8"), app);
  assert.ok(existsSync(failed));
});
