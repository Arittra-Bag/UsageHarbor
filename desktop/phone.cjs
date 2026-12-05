"use strict";
const http = require("node:http");
const { randomBytes, timingSafeEqual } = require("node:crypto");

const headers = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
  "Cross-Origin-Resource-Policy": "same-origin"
};
const assets = {
  "/": ["text/html; charset=utf-8", '<!doctype html><html><head><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/phone.css?token=TOKEN"></head><body><h1>Usage Harbor</h1><pre id="data">Loading</pre><script src="/phone.js?token=TOKEN"></script></body></html>'],
  "/phone.css": ["text/css; charset=utf-8", "body{font:16px system-ui;margin:2rem}pre{white-space:pre-wrap}"],
  "/phone.js": ["text/javascript; charset=utf-8", 'fetch("/data.json"+location.search).then(r=>{if(!r.ok)throw Error();return r.json()}).then(data=>{document.getElementById("data").textContent=JSON.stringify(data,null,2)}).catch(()=>{document.getElementById("data").textContent="Could not load usage."})']
};
function start({ address = "127.0.0.1", port = 0, data }) {
  const token = randomBytes(32).toString("hex");
  const clients = new Map();
  const server = http.createServer((req, res) => {
    for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
    const reply = (status, body = "") => { res.statusCode = status; res.end(req.method === "HEAD" ? undefined : body); };
    let bytes = 0;
    req.on("data", chunk => { bytes += chunk.length; if (bytes > 1024 && !res.headersSent) { req.pause(); res.setHeader("Connection", "close"); res.once("finish", () => req.socket.destroy()); reply(413); } });
    req.on("error", () => res.destroy());
    req.on("end", () => {
      if (bytes > 1024) return;
      const client = req.socket.remoteAddress;
      const now = Date.now();
      for (const [key, times] of clients) if (now - times[times.length - 1] >= 60000) clients.delete(key);
      if (!clients.has(client) && clients.size >= 1024) return reply(429);
      const recent = (clients.get(client) ?? []).filter(at => now - at < 60000);
      if (recent.length >= 120) return reply(429);
      recent.push(now); clients.set(client, recent);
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
      if (url.pathname === "/data.json") {
        try { res.setHeader("Content-Type", "application/json; charset=utf-8"); return reply(200, JSON.stringify(data())); }
        catch { return reply(500); }
      }
      const [type, body] = assets[url.pathname];
      res.setHeader("Content-Type", type);
      return reply(200, body.replaceAll("TOKEN", token));
    });
    req.resume();
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 1000;
  server.maxConnections = 128;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, address, () => { server.removeListener("error", reject); resolve({ server, token, url: `http://${address}:${server.address().port}/?token=${token}` }); });
  });
}
module.exports = { start, headers };
