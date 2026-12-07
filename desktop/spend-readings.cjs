"use strict";
const fs = require("node:fs");
const path = require("node:path");

const SAMPLE = /^([a-f0-9]{64})-(\d{16})-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/;
const NOTICE = /^([a-f0-9]{64})\.(?:pending|\d+(?:\.\d+)?(?:e[+-]?\d+)?\.warned)$/;
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const PRUNE_LIMIT = 128;

function sets(dir, folder) {
  if (!/^[a-f0-9]{64}$/.test(folder) || !fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  const owned = new RegExp(`^(?:samples|retired)-${folder}-[a-f0-9]{32}$`);
  return fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory() && owned.test(entry.name)).map(entry => path.join(dir, entry.name));
}

function* files(set) {
  const dir = fs.opendirSync(set);
  try {
    for (let entry; (entry = dir.readSync());) {
      if (entry.isFile() && (SAMPLE.test(entry.name) || NOTICE.test(entry.name))) yield path.join(set, entry.name);
    }
  } finally { dir.closeSync(); }
}

function hasReadings(paths) {
  for (const set of sets(paths.dir, paths.id)) {
    const [file] = files(set);
    if (file !== undefined) return true;
  }
  return false;
}

function deleteReadings(paths) {
  for (const set of sets(paths.dir, paths.id)) {
    const owned = [...files(set)];
    for (const file of owned) fs.rmSync(file, { force: true });
  }
}

function retire(paths, changeSettings) {
  const moved = [];
  try {
    for (const set of sets(paths.dir, paths.id)) {
      const name = path.basename(set);
      if (!name.startsWith("samples-")) continue;
      const target = path.join(paths.dir, `retired-${name.slice("samples-".length)}`);
      fs.renameSync(set, target);
      moved.push([target, set]);
    }
    changeSettings();
  } catch (error) {
    const errors = [];
    for (const [target, set] of moved.reverse()) {
      try { fs.renameSync(target, set); } catch (cause) { errors.push(cause.message); }
    }
    if (errors.length) throw new Error(`${error.message} Could not restore the warning data: ${errors.join(", ")}`);
    throw error;
  }
}

function pruneOld(set, names, now, remaining = PRUNE_LIMIT) {
  if (!fs.lstatSync(set, { throwIfNoEntry: false })?.isDirectory()) return remaining;
  const cutoff = now - SESSION_MS;
  const live = new Set();
  for (const name of names) {
    const sample = SAMPLE.exec(name);
    if (!sample) continue;
    if (remaining > 0 && Number(sample[2]) < cutoff) {
      const file = path.join(set, name);
      if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
        fs.rmSync(file, { force: true });
        remaining--;
      }
    } else live.add(sample[1]);
  }
  // Notices for sessions with a retained reading still enforce one warning per amount.
  for (const name of names) {
    if (remaining === 0) break;
    const notice = NOTICE.exec(name);
    if (!notice || live.has(notice[1])) continue;
    const file = path.join(set, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.mtimeMs < cutoff) {
      fs.rmSync(file, { force: true });
      remaining--;
    }
  }
  return remaining;
}

function pruneFolder(paths, now = Date.now()) {
  let remaining = PRUNE_LIMIT;
  for (const set of sets(paths.dir, paths.id)) {
    remaining = pruneOld(set, fs.readdirSync(set), now, remaining);
    if (remaining === 0) break;
  }
}

module.exports = { sets, hasReadings, deleteReadings, retire, pruneOld, pruneFolder };
