'use strict';

const fs = require('node:fs');
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');

function walIndex(file) {
  const fd = fs.openSync(file + '-shm', 'r');
  try {
    const header = Buffer.alloc(96);
    if (fs.readSync(fd, header) !== header.length || !header.subarray(0, 48).equals(header.subarray(48))) return null;
    const read = header.readUInt32LE(0) === 3007000 ? offset => header.readUInt32LE(offset) : offset => header.readUInt32BE(offset);
    if (read(0) !== 3007000 || header[12] !== 1) return null;
    return { frames: read(16), salts: header.subarray(32, 40), checksum: [read(24), read(28)] };
  } finally {
    fs.closeSync(fd);
  }
}

function readable(file, walSize, shmSize) {
  const index = shmSize ? walIndex(file) : null;
  if ((shmSize && !index) || (!walSize && index?.frames)) return false;
  if (walSize) {
    // SQLite can read the previous checkpoint despite an incomplete WAL. Check its frame boundaries first.
    const handle = fs.openSync(file + '-wal', 'r');
    try {
      const header = Buffer.alloc(32);
      if (fs.readSync(handle, header) !== header.length || (header.readUInt32BE(0) & ~1) !== 0x377f0682) return false;
      const page = header.readUInt32BE(8);
      if (page < 512 || page > 65536 || (page & (page - 1)) || (walSize - 32) % (page + 24)) return false;
      if (index?.frames) {
        const end = Buffer.alloc(24);
        const start = 32 + (index.frames - 1) * (page + 24);
        if (start + 24 + page > walSize || !index.salts.equals(header.subarray(16, 24))
            || fs.readSync(handle, end, 0, end.length, start) !== end.length || !index.salts.equals(end.subarray(8, 16))
            || index.checksum[0] !== end.readUInt32BE(16) || index.checksum[1] !== end.readUInt32BE(20)) return false;
      }
    } finally {
      fs.closeSync(handle);
    }
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare('PRAGMA quick_check(1)').get()?.quick_check === 'ok';
  } finally {
    db.close();
  }
}

parentPort.postMessage(workerData.map(({ file, walSize, shmSize }) => {
  try { return readable(file, walSize, shmSize); }
  catch { return false; }
}));
