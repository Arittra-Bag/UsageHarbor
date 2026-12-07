"use strict";
const { closeSync, fsyncSync, ftruncateSync, openSync, readFileSync, writeFileSync } = require("node:fs");
const { extname, join } = require("node:path");
const query = require("./query.cjs");
const exporter = require("./export.cjs");
const { readReportAccounts } = require("./server-report.cjs");

function saveWeeklyDigest(directory, settings, now = new Date()) {
  if (settings.digestAuto !== true || typeof settings.digestFolder !== "string" || !settings.digestFolder) return false;
  const folder = settings.digestFolder, name = exporter.weeklyDigestFilename(now);
  const record = join(directory, "weekly-digest.json");
  let saved;
  try { saved = JSON.parse(readFileSync(record, "utf8")); } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  if (saved?.folder === folder && saved?.week === name) return true;
  const db = query.open(directory);
  try {
    const text = exporter.finalizeWeeklyDigest(exporter.weeklyDigest(db, { now, accounts: readReportAccounts(directory) }));
    const ext = extname(name), stem = name.slice(0, name.length - ext.length);
    for (let n = 1; n <= 100; n++) {
      const file = n === 1 ? name : `${stem} (${n})${ext}`;
      let fd;
      try { fd = openSync(join(folder, file), "wx", 0o600); } catch (error) {
        if (error.code === "EEXIST") continue;
        throw error;
      }
      try {
        writeFileSync(fd, text, "utf8");
        fsyncSync(fd);
      } catch (error) {
        // Empty only the file this save opened, even if another program has replaced its name.
        try { ftruncateSync(fd); } catch { /* Keep the original write error. */ }
        throw error;
      } finally { closeSync(fd); }
      writeFileSync(record, JSON.stringify({ folder, week: name, file }));
      return true;
    }
    throw new Error("Every name for the weekly digest is taken.");
  } finally { db.close(); }
}
module.exports = { saveWeeklyDigest };
