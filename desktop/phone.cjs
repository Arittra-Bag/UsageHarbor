"use strict";
const http = require("node:http");
const { randomBytes, timingSafeEqual } = require("node:crypto");
const query = require("./query.cjs");

const headers = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
  "Cross-Origin-Resource-Policy": "same-origin"
};
const assets = {
  "/": ["text/html; charset=utf-8", '<!doctype html><html><head><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/phone.css?token=TOKEN"></head><body><h1>Usage Harbor</h1><section><h2>Limits</h2><pre id="limits">Loading</pre></section><section><h2>Today</h2><pre id="today">Loading</pre></section><section><h2>This month</h2><pre id="monthly">Loading</pre></section><script src="/phone.js?token=TOKEN"></script></body></html>'],
  "/phone.css": ["text/css; charset=utf-8", "body{font:16px system-ui;margin:2rem}pre{white-space:pre-wrap}"],
  "/phone.js": ["text/javascript; charset=utf-8", 'function limit(row){const lines=[row.provider+" — "+row.window];if(row.kind==="estimate")lines.push("Estimated");if(row.usedSince)lines.push("Snapshot as of "+(row.readAt??"unknown")+" — more was used since.");if(row.unlimited)lines.push("Unlimited");else if(row.usedPercent!=null)lines.push(row.usedPercent+"% used");else if(row.kind!=="estimate")lines.push("Usage unknown");if(row.used!=null&&row.entitlement!=null)lines.push(row.used+" of "+row.entitlement+" used");if(row.kind==="estimate"){lines.push("Cost: "+(row.cost==null?"unknown":"$"+row.cost));if(row.calls!=null)lines.push(row.calls+" calls")}if(row.resetsAt)lines.push("Resets: "+row.resetsAt);if(row.runOutAt&&!row.usedSince)lines.push("Run out: "+row.runOutAt);if(row.source)lines.push("Source: "+row.source);if(row.readAt&&!row.usedSince)lines.push("Read: "+row.readAt);return lines.join("\\n")}fetch("/data.json"+location.search).then(r=>{if(!r.ok)throw Error();return r.json()}).then(data=>{for(const id of ["limits","today","monthly"])document.getElementById(id).textContent=data[id].length?data[id].map(row=>id==="limits"?limit(row):Object.entries(row).map(([key,value])=>key+": "+(value??"unknown")).join("\\n")).join("\\n\\n"):"No data."}).catch(()=>{for(const id of ["limits","today","monthly"])document.getElementById(id).textContent="Could not load usage."})']
};
function ipv4(value) {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value)) return null;
  const parts = value.split(".").map(Number);
  return parts.some(part => part > 255) ? null : parts.reduce((n, part) => (n * 256 + part) >>> 0, 0);
}
function privateAddress(address) {
  const n = ipv4(address);
  return n !== null && ((n >>> 24) === 10 || (n >>> 20) === 0xac1 || (n >>> 16) === 0xc0a8);
}
function subnet(address, mask) {
  const ip = ipv4(address), bits = ipv4(mask);
  if (ip === null || bits === null || bits < 0xff000000 || bits > 0xfffffffc || ((~bits >>> 0) & ((~bits >>> 0) + 1)) !== 0) return null;
  return { network: (ip & bits) >>> 0, mask: bits };
}
function localInterfaces(interfaces) {
  const result = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const item of entries ?? []) {
      if (item.family === "IPv4" && !item.internal && privateAddress(item.address) && subnet(item.address, item.netmask)) result.push({ name, address: item.address, netmask: item.netmask });
    }
  }
  return result;
}
function peerAllowed(peer, address, netmask) {
  if (address === "127.0.0.1") return peer === "127.0.0.1";
  const range = subnet(address, netmask), ip = ipv4(peer);
  return !!range && privateAddress(peer) && ip !== null && ((ip & range.mask) >>> 0) === range.network;
}
function monthlyData(db, options) {
  return { monthly: query.monthly(db, options).map(({ month, tool, cost, tokens, unpriced, partial, missingInput, missingOutput, cacheWrite, cacheWrite1h, reasoning }) => ({
    month, tool, cost, tokens, unpriced, partial,
    ...(missingInput !== undefined ? { missingInput } : {}),
    ...(missingOutput !== undefined ? { missingOutput } : {}),
    ...(cacheWrite !== undefined ? { cacheWrite } : {}),
    ...(cacheWrite1h !== undefined ? { cacheWrite1h } : {}),
    ...(reasoning !== undefined ? { reasoning } : {})
  })) };
}
function pageData(db, now = new Date()) {
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return {
    limits: query.limits(db, { now }).map(({ provider, window, usedPercent, resetsAt, source, readAt, runOutAt, usedSince, kind, unlimited, used, entitlement, cost, calls }) => ({ provider, window, usedPercent, resetsAt, source, readAt, runOutAt, usedSince, kind, unlimited, used, entitlement, cost, calls })),
    today: monthlyData(db, { since: day, until: day }).monthly,
    monthly: monthlyData(db, { since: `${day.slice(0, 7)}-01`, until: day }).monthly
  };
}
function start({ address = "127.0.0.1", netmask, port = 0, data }) {
  if (address !== "127.0.0.1" && (!privateAddress(address) || !subnet(address, netmask))) throw new Error("Invalid local network address.");
  const token = randomBytes(32).toString("hex");
  const clients = new Map();
  const closing = new WeakSet();
  function rateLimited(client) {
    const now = Date.now();
    for (const [key, times] of clients) if (now - times[times.length - 1] >= 60000) clients.delete(key);
    if (!clients.has(client) && clients.size >= 1024) return true;
    const recent = (clients.get(client) ?? []).filter(at => now - at < 60000);
    if (recent.length >= 120) return true;
    recent.push(now); clients.set(client, recent);
    return false;
  }
  function route(req, res, reply, expectation = false, oversized = false) {
    const client = req.socket.remoteAddress;
    if (!peerAllowed(client, address, netmask)) return reply(403);
    if (rateLimited(client)) return reply(429);
    if (req.headers.host !== `${address}:${server.address().port}`) return reply(421);
    if (req.method !== "GET" && req.method !== "HEAD") { res.setHeader("Allow", "GET, HEAD"); return reply(405); }
    let url;
    const rawPath = req.url.split("?")[0];
    if (!Object.hasOwn(assets, rawPath) && rawPath !== "/data.json") return reply(404);
    try { url = new URL(req.url, "http://localhost"); } catch { return reply(404); }
    if (!Object.hasOwn(assets, url.pathname) && url.pathname !== "/data.json") return reply(404);
    {
      const supplied = url.searchParams.get("token") ?? "";
      const actual = Buffer.from(supplied);
      const expected = Buffer.from(token);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return reply(403);
    }
    if (oversized) return reply(413);
    if (expectation) return reply(417);
    if (url.pathname === "/data.json") {
      try { res.setHeader("Content-Type", "application/json; charset=utf-8"); return reply(200, JSON.stringify(data())); }
      catch { return reply(500); }
    }
    const [type, body] = assets[url.pathname];
    res.setHeader("Content-Type", type);
    return reply(200, body.replaceAll("TOKEN", token));
  }
  function handle(req, res, expectation = false) {
    if (closing.has(req.socket)) {
      req.pause();
      req.on("error", () => req.socket?.destroy());
      return;
    }
    for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
    const reply = (status, body = "") => { res.statusCode = status; res.end(req.method === "HEAD" ? undefined : body); };
    if (expectation) {
      const socket = req.socket;
      closing.add(socket);
      res.setHeader("Connection", "close");
      res.once("finish", () => socket.destroy());
      req.on("error", () => res.destroy());
      return route(req, res, reply, true, Number(req.headers["content-length"]) > 1024);
    }
    let bytes = 0;
    req.on("data", chunk => { bytes += chunk.length; if (bytes > 1024 && !res.headersSent) { req.pause(); closing.add(req.socket); res.setHeader("Connection", "close"); res.once("finish", () => req.socket.destroy()); route(req, res, reply, false, true); } });
    req.on("error", () => res.destroy());
    req.on("end", () => {
      if (bytes <= 1024) route(req, res, reply);
    });
    req.resume();
  }
  const server = http.createServer((req, res) => handle(req, res));
  server.on("clientError", (error, socket) => socket.destroy());
  server.on("checkContinue", (req, res) => handle(req, res, true));
  server.on("checkExpectation", (req, res) => handle(req, res, true));
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 1000;
  server.maxConnections = 128;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, address, () => { server.removeListener("error", reject); resolve({ server, token, url: `http://${address}:${server.address().port}/?token=${token}` }); });
  });
}
module.exports = { start, headers, localInterfaces, peerAllowed, monthlyData, pageData };
