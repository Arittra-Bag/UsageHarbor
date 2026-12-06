"use strict";
const { closeSync, existsSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } = require("node:fs");
const { randomUUID } = require("node:crypto");
const { join } = require("node:path");
const query = require("./query.cjs");
const exporter = require("./export.cjs");

function saveWeeklyDigest(directory, settings, now = new Date()) {
  if (settings.digestAuto !== true || typeof settings.digestFolder !== "string" || !settings.digestFolder) return false;
  const name = exporter.weeklyDigestFilename(now);
  const file = join(settings.digestFolder, name);
  // Present only while the no hard link path below writes this digest, so a run cut off there is finished now.
  const marker = join(settings.digestFolder, `.${name}.partial`);
  if (existsSync(marker)) {
    // Only the exact file a save created, named by its identity in the marker, is ours to finish. A marker without
    // one, or a file that does not match it, means any file at the digest name belongs to someone else and stays.
    let owned = null;
    try { owned = JSON.parse(readFileSync(marker, "utf8")); } catch { owned = null; }
    const found = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    // Some Windows filesystems report inode 0, so an identity that cannot tell files apart never deletes.
    const ours = found?.isFile() && typeof owned?.ino === "string" && owned.ino !== "0" && owned.ino === String(found.ino)
      && owned.dev === String(found.dev) && Number.isSafeInteger(owned.size);
    // Ours and complete stays, ours and cut off is removed and written again.
    if (ours && !(found.size === BigInt(owned.size) && readFileSync(file, "utf8").endsWith(exporter.finalizeWeeklyDigest("")))) unlinkSync(file);
    unlinkSync(marker);
  }
  if (existsSync(file)) return false;
  const db = query.open(directory);
  try {
    const text = exporter.finalizeWeeklyDigest(exporter.weeklyDigest(db, { now }));
    const temporary = join(settings.digestFolder, `.usage-harbor-digest-${randomUUID()}.tmp`);
    const fd = openSync(temporary, "wx", 0o600);
    try {
      try { writeFileSync(fd, text, "utf8"); fsyncSync(fd); } finally { closeSync(fd); }
      try { linkSync(temporary, file); } catch (error) {
        if (error.code === "EEXIST") return false;
        // A folder without hard links (exFAT, FAT, some shares) gets the digest by exclusive create instead.
        // This write is not atomic, so the marker stays until it is done and the next save finishes a cut off one.
        try { writeFileSync(marker, "", { flag: "wx", mode: 0o600 }); } catch (failure) {
          if (failure.code === "EEXIST") return false;
          throw failure;
        }
        let out;
        try { out = openSync(file, "wx", 0o600); } catch (failure) {
          unlinkSync(marker);
          if (failure.code === "EEXIST") return false;
          throw failure;
        }
        let written = false;
        try {
          // The marker names this file, so the next save only ever finishes the digest this save created.
          const { dev, ino } = fstatSync(out, { bigint: true });
          writeFileSync(marker, JSON.stringify({ dev: String(dev), ino: String(ino), size: Buffer.byteLength(text, "utf8") }));
          writeFileSync(out, text, "utf8"); fsyncSync(out); written = true;
        } finally {
          closeSync(out);
          // The file was created just now, so a failed write removes only our own partial digest.
          if (!written) unlinkSync(file);
          rmSync(marker, { force: true });
        }
      }
      return true;
    } finally { unlinkSync(temporary); }
  } finally { db.close(); }
}
module.exports = { saveWeeklyDigest };
