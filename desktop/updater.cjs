"use strict";
// Update and restart. On a click, this downloads the computer's installer from the GitHub release, checks it against
// the release's SHA256SUMS.txt and puts it in place the way site/install.sh and site/install.ps1 do. That is the same
// trust as the one-line installers: only this repository's release files, checked against the release's checksums.
const { createHash } = require("node:crypto");
const { createWriteStream } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const DOWNLOADS = `${require("../package.json").homepage}/releases/download/`;
const SCOOP_UPDATE = "scoop update usage-harbor";
const APP_ID = "com.usageharbor.desktop";
const BUNDLE = "Usage Harbor.app";
// Temp folders and the macOS staging folder start with this, and only folders named so are ever deleted.
const PREFIX = "usage-harbor-update-";
// Installers are about 150 MB. A download past this is not a Usage Harbor installer.
const MAX_BYTES = 600 * 1024 * 1024;
// Leftovers younger than this may belong to an update that is still running.
const LEFTOVER_AGE = 3600000;

// How this copy can replace itself, or null. Linux needs apt-get with sudo and a Store copy updates through the Store,
// so they keep the download and the one-line installer. A Mac app run from the disk image or from App Translocation's
// read-only copy has no folder of its own to update.
function isScoop(platform, execPath) {
  return platform === "win32" && typeof execPath === "string" && /(?:^|\\)apps\\usage-harbor(?:\\[^\\]+)+\\usage harbor\.exe$/i.test(path.win32.normalize(execPath));
}

function inPlace({ platform, isPackaged, execPath, windowsStore, writable }) {
  if (!isPackaged || windowsStore || isScoop(platform, execPath)) return null;
  if (platform === "win32") return { kind: "nsis" };
  if (platform !== "darwin") return null;
  const bundle = path.posix.resolve(execPath, "../../..");
  if (path.posix.basename(bundle) !== BUNDLE || bundle.startsWith("/Volumes/") || bundle.includes("/AppTranslocation/")) return null;
  return writable(path.posix.dirname(bundle)) ? { kind: "mac", bundle } : null;
}

// SHA256SUMS.txt lines read "<hash>  <name>", or "<hash> *<name>" in binary mode.
function parseSums(text) {
  const sums = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/i.exec(line.trim());
    if (match) sums.set(match[2], match[1].toLowerCase());
  }
  return sums;
}

// Both files must sit in the release of the version on offer, as this repository's release workflow names them.
function releaseFiles({ version, download, sums }) {
  const base = `${DOWNLOADS}v${version}/`;
  const name = typeof download === "string" && download.startsWith(base) ? download.slice(base.length) : "";
  if (!/^UsageHarbor-[\w.-]+\.(dmg|exe)$/.test(name) || sums !== base + "SHA256SUMS.txt") {
    throw new Error("The release files are not where Usage Harbor expects them.");
  }
  return { name, download, sums };
}

async function get(url, fetch, signal) {
  const response = await fetch(url, { headers: { "user-agent": "UsageHarbor" }, redirect: "follow", signal });
  if (!response.ok || !response.body) throw new Error(`GitHub answered ${response.status} for ${url.split("/").pop()}.`);
  return response;
}

// Streams the file to disk and returns its SHA-256. progress gets a share from 0 to 1 when the size is known.
async function download(url, file, { fetch = globalThis.fetch, signal, progress = () => {}, max = MAX_BYTES } = {}) {
  const response = await get(url, fetch, signal);
  const total = Number(response.headers.get("content-length")) || 0;
  if (total > max) throw new Error("The download is larger than any Usage Harbor installer.");
  const hash = createHash("sha256");
  let size = 0;
  const count = new Transform({
    transform(chunk, _encoding, done) {
      size += chunk.length;
      if (size > max) return done(new Error("The download is larger than any Usage Harbor installer."));
      hash.update(chunk);
      if (total) progress(size / total);
      done(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body), count, createWriteStream(file));
  return hash.digest("hex");
}

// Downloads the installer into dir and checks it against the release's SHA256SUMS.txt. Returns its path.
async function fetchVerified(release, dir, options = {}) {
  const { name, download: url, sums } = releaseFiles(release);
  const want = parseSums(await (await get(sums, options.fetch ?? globalThis.fetch, options.signal)).text()).get(name);
  if (!want) throw new Error(`${name} is not listed in SHA256SUMS.txt. Nothing was installed.`);
  const file = path.join(dir, name);
  const got = await download(url, file, options);
  if (got !== want) {
    await fs.rm(file, { force: true });
    throw new Error(`The checksum of ${name} does not match SHA256SUMS.txt. Nothing was installed.`);
  }
  return file;
}

const run = (file, args) => new Promise((done, fail) =>
  execFile(file, args, { timeout: 300000 }, (error, stdout) => (error ? fail(error) : done(String(stdout)))));

// Copies the new app out of the disk image into a staging folder beside the installed one, so the swap after quitting
// is two renames on the same disk. The image is detached again either way.
async function stageMac(dmg, bundle, dir) {
  const mount = path.join(dir, "mnt");
  await fs.mkdir(mount);
  await run("hdiutil", ["attach", dmg, "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", mount, "-quiet"]);
  let stage;
  try {
    const source = path.join(mount, BUNDLE);
    const id = (await run("plutil", ["-extract", "CFBundleIdentifier", "raw", path.join(source, "Contents", "Info.plist")])).trim();
    if (id !== APP_ID) throw new Error(`The disk image holds no ${BUNDLE}. Nothing was installed.`);
    stage = await fs.mkdtemp(path.join(path.dirname(bundle), "." + PREFIX));
    await run("ditto", [source, path.join(stage, BUNDLE)]);
    return stage;
  } catch (error) {
    if (stage) await fs.rm(stage, { recursive: true, force: true });
    throw error;
  } finally {
    // GitHub's macOS runners show that a detach can fail once with "Resource busy", so it is forced the second time.
    await run("hdiutil", ["detach", mount, "-quiet"]).catch(() => run("hdiutil", ["detach", mount, "-force", "-quiet"])).catch(() => {});
  }
}

// Runs after Usage Harbor quits: the same swap as install.sh, then opens whichever app is in place. When the new app
// could not take the old one's place, it leaves an empty FAILED file in the app data folder for the next start.
const FAILED = "update-failed";
const SWAP = `#!/bin/sh
pid="$1"; stage="$2"; app="$3"; tmp="$4"; failed="$5"
bundle="Usage Harbor.app"
# Only the folders this update made are ever deleted.
case "$stage" in */.${PREFIX}*) ;; *) exit 1 ;; esac
case "$tmp" in */${PREFIX}*) ;; *) exit 1 ;; esac
case "$app" in */"$bundle") ;; *) exit 1 ;; esac
case "$failed" in */${FAILED}) ;; *) exit 1 ;; esac
waited=0
while kill -0 "$pid" 2>/dev/null; do
  waited=$((waited + 1))
  [ "$waited" -le 60 ] || break
  sleep 0.5
done
# A signal between the two moves would leave the folder without an app, so none stops the swap from here on.
trap '' HUP INT TERM
# macOS can refuse the move under Privacy & Security, App Management. The old app then stays where it was.
if ! kill -0 "$pid" 2>/dev/null && [ -d "$stage/$bundle" ] && mkdir "$stage/old" && mv "$app" "$stage/old/$bundle"; then
  # The old app is only deleted once the new one is in place. A failed move puts it back.
  mv "$stage/$bundle" "$app" || { mv "$stage/old/$bundle" "$app"; : > "$failed"; }
else
  : > "$failed"
fi
open "$app"
[ ! -e "$app" ] || rm -rf "$stage"
rm -rf "$tmp"
`;

// Starts a program that outlives this one. A file the system will not run, as one an antivirus removed after its
// checksum passed, fails here, so the caller never quits for an installer that did not start.
const launch = (file, args) => new Promise((done, fail) => {
  const child = spawn(file, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.once("error", fail);
  child.once("spawn", () => { child.unref(); done(); });
});

// Hands over to the installer once this process quits. The caller quits the app right after.
async function handOver(plan, file, dir, pid, failed) {
  // The flags electron-updater uses: --updated lets the app exit before the installer closes it, /S installs
  // silently into the same folder, and --force-run opens the new version.
  if (plan.kind === "nsis") return launch(file, ["--updated", "/S", "--force-run"]);
  const stage = await stageMac(file, plan.bundle, dir);
  const script = path.join(dir, "swap.sh");
  await fs.writeFile(script, SWAP, { mode: 0o700 });
  await launch("/bin/sh", [script, String(pid), stage, plan.bundle, dir, failed]);
}

// Deletes what an earlier update left behind: temp folders and macOS staging folders named with PREFIX and older
// than an hour. A folder that holds the running app is kept.
async function sweep(folders, running, now = Date.now()) {
  for (const folder of folders) {
    const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.replace(/^\./, "").startsWith(PREFIX)) continue;
      const full = path.join(folder, entry.name);
      if (running.startsWith(full + path.sep)) continue;
      const stat = await fs.stat(full).catch(() => null);
      if (stat && now - stat.mtimeMs > LEFTOVER_AGE) await fs.rm(full, { recursive: true, force: true }).catch(() => {});
    }
  }
}

module.exports = { DOWNLOADS, SCOOP_UPDATE, isScoop, inPlace, parseSums, releaseFiles, download, fetchVerified, stageMac, handOver, sweep, SWAP, PREFIX, BUNDLE, FAILED };
