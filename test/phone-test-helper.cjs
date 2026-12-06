"use strict";
const http = require("node:http");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { openLedger } = require("../desktop/ledger.cjs");
const query = require("../desktop/query.cjs");
const phone = require("../desktop/phone.cjs");

async function phoneResponse(t, prefix, seed) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  let ledger, writer, db, server;
  t.after(async () => {
    try {
      if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    } finally {
      try { db?.close(); }
      finally {
        try { writer?.close(); }
        finally {
          try { ledger?.close(); }
          finally { rmSync(dir, { recursive: true, force: true }); }
        }
      }
    }
  });
  const file = join(dir, "usage.sqlite");
  ledger = openLedger(file);
  ledger.close(); ledger = null;
  writer = new DatabaseSync(file);
  seed(writer);
  writer.close(); writer = null;
  db = query.open(dir);
  const running = await phone.start({ data: () => phone.monthlyData(db) });
  server = running.server;
  return new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${server.address().port}/data.json?token=${running.token}`, res => {
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
  });
}
module.exports = { phoneResponse };
