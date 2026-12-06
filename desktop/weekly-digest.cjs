"use strict";
const { closeSync, existsSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const query = require("./query.cjs");
const exporter = require("./export.cjs");

function saveWeeklyDigest(directory, settings, now = new Date()) {
  if (settings.digestAuto !== true || typeof settings.digestFolder !== "string" || !settings.digestFolder) return false;
  const name = exporter.weeklyDigestFilename(now);
  const file = join(settings.digestFolder, name);
  // The whole digest is written here first, and only a save that stopped part way leaves this file behind.
  const temporary = join(settings.digestFolder, `.${name}.usage-harbor.tmp`);
  const left = lstatSync(temporary, { throwIfNoEntry: false });
  if (left) {
    // A folder without hard links gets a copy of the whole temporary file, so a copy cut off there is a strict
    // prefix of it. Only that is removed, and any other file at the digest name stays byte for byte.
    const whole = left.isFile() ? readFileSync(temporary) : Buffer.alloc(0);
    const found = lstatSync(file, { throwIfNoEntry: false });
    if (found?.isFile() && found.size < whole.length && whole.toString("utf8").endsWith(exporter.finalizeWeeklyDigest(""))
        && readFileSync(file).equals(whole.subarray(0, found.size))) unlinkSync(file);
    unlinkSync(temporary);
  }
  if (existsSync(file)) return false;
  const db = query.open(directory);
  try {
    const text = exporter.finalizeWeeklyDigest(exporter.weeklyDigest(db, { now }));
    const fd = openSync(temporary, "wx", 0o600);
    try {
      try { writeFileSync(fd, text, "utf8"); fsyncSync(fd); } finally { closeSync(fd); }
      try { linkSync(temporary, file); } catch (error) {
        if (error.code === "EEXIST") return false;
        // A folder without hard links (exFAT, FAT, some shares) gets the digest by exclusive create instead.
        // The temporary file stays until this copy is whole, so the next save can finish a copy that was cut off.
        let out;
        try { out = openSync(file, "wx", 0o600); } catch (failure) {
          if (failure.code === "EEXIST") return false;
          throw failure;
        }
        let written = false;
        try { writeFileSync(out, text, "utf8"); fsyncSync(out); written = true; } finally {
          closeSync(out);
          // The file was created just now, so a failed write removes only our own partial digest.
          if (!written) unlinkSync(file);
        }
      }
      return true;
    } finally { unlinkSync(temporary); }
  } finally { db.close(); }
}
module.exports = { saveWeeklyDigest };
