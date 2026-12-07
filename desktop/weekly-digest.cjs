"use strict";
const { closeSync, fsyncSync, ftruncateSync, linkSync, lstatSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { randomUUID } = require("node:crypto");
const { extname, join } = require("node:path");
const query = require("./query.cjs");
const exporter = require("./export.cjs");

const PREFIX = ".usage-harbor-weekly-digest-", SUFFIX = ".usage-harbor.tmp";

// Removes temporary files of any week that saves of this install left behind. The app runs one instance and saves
// one digest at a time, so such a file belongs to a save that stopped. Another install's file stays, whatever its
// age, and a file at a digest name is never touched.
function removeStopped(folder, writer) {
  for (const entry of readdirSync(folder)) {
    if (!entry.startsWith(PREFIX) || !entry.endsWith(`.${writer}${SUFFIX}`)) continue;
    const left = join(folder, entry);
    if (lstatSync(left, { throwIfNoEntry: false })?.isFile()) rmSync(left, { force: true });
  }
}

// Publishes the whole digest at target only when that name is free. False when another file has it.
function publish(temporary, target, text) {
  try { linkSync(temporary, target); return true; } catch (error) {
    if (error.code === "EEXIST") return false;
  }
  // A folder without hard links (exFAT, FAT, some shares) gets the digest by exclusive create and one whole write.
  let out;
  try { out = openSync(target, "wx", 0o600); } catch (failure) {
    if (failure.code === "EEXIST") return false;
    throw failure;
  }
  let written = false;
  try { writeFileSync(out, text, "utf8"); fsyncSync(out); written = true; } finally {
    // A failed write empties only its own file through its handle and never touches the name again, as another
    // file may have it by now. The empty file stays, and the next save goes next to it.
    if (!written) try { ftruncateSync(out); } catch {}
    closeSync(out);
  }
  return true;
}

function saveWeeklyDigest(directory, settings, now = new Date()) {
  if (settings.digestAuto !== true || typeof settings.digestFolder !== "string" || !settings.digestFolder) return false;
  const folder = settings.digestFolder, name = exporter.weeklyDigestFilename(now);
  // Which week this app last delivered to which folder. A file at the digest name proves nothing about who wrote it.
  const record = join(directory, "weekly-digest.json");
  let saved = null;
  try { saved = JSON.parse(readFileSync(record, "utf8")); } catch {}
  // Already delivered counts as done, so the app stops retrying this week's digest.
  if (saved?.folder === folder && saved?.week === name) return true;
  // A random id for this install, kept before its first temporary file exists, so a leftover is always known as its own.
  let writer = saved?.writer;
  if (typeof writer !== "string" || !/^[0-9a-f-]{36}$/.test(writer)) {
    writer = randomUUID();
    writeFileSync(record, JSON.stringify({ ...saved, writer }));
  }
  // Each save writes the whole digest to a temporary file named for this install first, so two machines sharing the
  // folder never touch each other's file.
  const temporary = join(folder, `.${name}.${writer}${SUFFIX}`);
  removeStopped(folder, writer);
  const db = query.open(directory);
  try {
    const text = exporter.finalizeWeeklyDigest(exporter.weeklyDigest(db, { now }));
    const fd = openSync(temporary, "wx", 0o600);
    try {
      try { writeFileSync(fd, text, "utf8"); fsyncSync(fd); } finally { closeSync(fd); }
      // A file already at the name stays byte for byte, and the digest goes next to it as "name (2).md" and so on.
      const ext = extname(name), stem = name.slice(0, name.length - ext.length);
      for (let n = 1; n <= 100; n++) {
        const file = n === 1 ? name : `${stem} (${n})${ext}`;
        if (!publish(temporary, join(folder, file), text)) continue;
        writeFileSync(record, JSON.stringify({ writer, folder, week: name, file }));
        return true;
      }
      throw new Error("Every name for the weekly digest is taken.");
    } finally { rmSync(temporary, { force: true }); }
  } finally { db.close(); }
}
module.exports = { saveWeeklyDigest };
