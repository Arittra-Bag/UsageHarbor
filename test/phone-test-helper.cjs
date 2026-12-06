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
// Runs the served phone script against a stand-in page. Each node keeps its children, so textContent reads what a person sees.
function runPhoneScript(vm, script, payload) {
  const make = tag => {
    const node = { tag, children: [], className: "", style: {}, attributes: {}, own: "",
      setAttribute(key, value) { node.attributes[key] = String(value); },
      append(...more) { node.children.push(...more); },
      replaceChildren(...more) { node.children = more; node.own = ""; },
      get textContent() { return [node.own, ...node.children.map(child => child.textContent)].filter(Boolean).join("\n"); },
      set textContent(value) { node.own = String(value); node.children = []; } };
    return node;
  };
  const nodes = Object.fromEntries(["limits", "today", "monthly", "updated"].map(id => [id, make("div")]));
  const listeners = {}, timers = [];
  const document = { visibilityState: "visible", getElementById: id => nodes[id], createElement: make, addEventListener: (type, fn) => { listeners[type] = fn; } };
  const page = { nodes, listeners, timers, document, fetches: 0, payload };
  vm.runInNewContext(script, {
    fetch: async () => { page.fetches++; return { ok: true, json: async () => page.payload }; },
    location: { search: "?token=test" }, document, setInterval: (fn, ms) => timers.push([fn, ms])
  });
  return page;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
module.exports = { phoneResponse, runPhoneScript, settle };
