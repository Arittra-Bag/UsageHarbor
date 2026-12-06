"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomBytes } = require("node:crypto");
const { publicTools } = require("./export.cjs");

const PREFIX = "usage-harbor-";
const SUFFIX = ".json";
const MAX_BYTES = 2 * 1024 * 1024;
const HASH_RE = /^[0-9a-f]{16}$/;

function deviceHash(id) {
  if (typeof id !== "string" || !id.trim()) throw new Error("A device id is required.");
  return HASH_RE.test(id) ? id : createHash("sha256").update(id).digest("hex").slice(0, 16);
}

function cleanLabel(label) {
  const text = typeof label === "string" ? label.trim().slice(0, 64) : "";
  return text || "Computer";
}

function writeDeviceSnapshot(syncDir, { deviceId, label, report30d }) {
  if (typeof syncDir !== "string" || !syncDir.trim()) throw new Error("Choose a sync folder first.");
  const dir = path.resolve(syncDir);
  fs.mkdirSync(dir, { recursive: true });
  const hash = deviceHash(deviceId);
  const report = report30d ?? {};
  const totals = report.totals ?? {};
  const payload = {
    version: 1,
    deviceHash: hash,
    label: cleanLabel(label),
    updatedAt: new Date().toISOString(),
    rangeDays: 30,
    totals: {
      cost: Number.isFinite(totals.cost) ? totals.cost : 0,
      calls: Number.isFinite(totals.calls) ? totals.calls : 0,
      input: Number.isFinite(totals.input) ? totals.input : 0,
      cached: Number.isFinite(totals.cached) ? totals.cached : 0,
      output: Number.isFinite(totals.output) ? totals.output : 0,
    },
    byTool: publicTools(report.tools)
      .filter(tool => tool.cost > 0 || tool.calls > 0)
      .slice(0, 50)
      .map(tool => ({ id: String(tool.id ?? ""), name: String(tool.name ?? ""), cost: tool.cost, calls: tool.calls })),
    byDay: (report.series?.buckets ?? [])
      .map(bucket => ({ day: String(bucket.label ?? ""), cost: bucket.total ?? 0, calls: bucket.calls ?? 0 })),
  };
  const file = path.join(dir, `${PREFIX}${hash}${SUFFIX}`);
  // Others can write in a shared folder, so the temp name is unguessable and never opened through an existing link.
  const temp = `${file}.next-${randomBytes(16).toString("hex")}`;
  fs.writeFileSync(temp, JSON.stringify(payload, null, 2), { flag: "wx" });
  try {
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
  return { file, hash, updatedAt: payload.updatedAt };
}

function validSnapshot(data, expectedHash) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  if (data.version !== 1 || data.deviceHash !== expectedHash) return false;
  if (typeof data.updatedAt !== "string" || !Number.isFinite(Date.parse(data.updatedAt))) return false;
  if (!data.totals || typeof data.totals !== "object" || !Number.isFinite(data.totals.cost) || data.totals.cost < 0) return false;
  return true;
}

function readPeerSnapshots(syncDir, ownHash) {
  if (typeof syncDir !== "string" || !syncDir.trim()) return { peers: [], peerCount: 0, combined30dCost: 0, lastSyncAt: null };
  const dir = path.resolve(syncDir);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return { peers: [], peerCount: 0, combined30dCost: 0, lastSyncAt: null };
  }
  const peers = [];
  for (const name of names.sort()) {
    if (!name.startsWith(PREFIX) || !name.endsWith(SUFFIX)) continue;
    const hash = name.slice(PREFIX.length, -SUFFIX.length);
    if (!HASH_RE.test(hash) || hash === ownHash) continue;
    const file = path.join(dir, name);
    try {
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_BYTES) continue;
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!validSnapshot(data, hash)) continue;
      peers.push({
        deviceHash: hash,
        label: cleanLabel(data.label),
        updatedAt: data.updatedAt,
        cost: data.totals.cost,
        calls: Number.isFinite(data.totals.calls) ? data.totals.calls : 0,
        byTool: Array.isArray(data.byTool) ? data.byTool.filter(t => t && typeof t.name === "string" && Number.isFinite(t.cost)) : [],
      });
    } catch {
      // Skip malformed or unreadable peer files without blocking other peers.
    }
  }
  const combined30dCost = peers.reduce((sum, peer) => sum + peer.cost, 0);
  const lastSyncAt = peers.reduce((latest, peer) => (!latest || peer.updatedAt > latest ? peer.updatedAt : latest), null);
  return { peers, peerCount: peers.length, combined30dCost, lastSyncAt };
}

module.exports = { deviceHash, writeDeviceSnapshot, readPeerSnapshots };
