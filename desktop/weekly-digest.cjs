"use strict";
const { closeSync, existsSync, fsyncSync, linkSync, openSync, unlinkSync, writeFileSync } = require("node:fs");
const { randomUUID } = require("node:crypto");
const { join } = require("node:path");
const query = require("./query.cjs");
const exporter = require("./export.cjs");

function saveWeeklyDigest(directory, settings, now = new Date()) {
  if (settings.digestAuto !== true || typeof settings.digestFolder !== "string" || !settings.digestFolder) return false;
  const file = join(settings.digestFolder, exporter.weeklyDigestFilename(now));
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
        // shortcut: this write is not atomic, a crash mid-write of these few KB leaves a partial file, fine for a digest.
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
