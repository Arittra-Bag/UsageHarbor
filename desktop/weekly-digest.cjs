"use strict";
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const query = require("./query.cjs");
const exporter = require("./export.cjs");

function saveWeeklyDigest(directory, settings, now = new Date()) {
  if (settings.digestAuto !== true || typeof settings.digestFolder !== "string" || !settings.digestFolder) return false;
  const db = query.open(directory);
  try {
    const text = exporter.finalizeWeeklyDigest(exporter.weeklyDigest(db, { now }));
    try {
      writeFileSync(join(settings.digestFolder, exporter.weeklyDigestFilename(now)), text, { encoding: "utf8", flag: "wx" });
      return true;
    } catch (error) {
      if (error.code === "EEXIST") return false;
      throw error;
    }
  } finally { db.close(); }
}
module.exports = { saveWeeklyDigest };
