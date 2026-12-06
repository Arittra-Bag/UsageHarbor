"use strict";
const http = require("node:http");
const { randomBytes, timingSafeEqual } = require("node:crypto");
const query = require("./query.cjs");
const { SOURCES } = require("./sources.cjs");

const headers = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
  "Cross-Origin-Resource-Policy": "same-origin"
};
// The page script, sent as source text: it runs in the phone's browser, never in this process. Values land as text only.
function phoneScript() {
  const $ = id => document.getElementById(id);
  const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text != null) node.textContent = text; return node; };
  const number = new Intl.NumberFormat();
  const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  const precise = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
  const stamp = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
  const count = value => number.format(value ?? 0);
  const plural = (n, one, many) => count(n) + " " + (n === 1 ? one : many);
  const when = value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? String(value) : stamp.format(date); };
  function money(value) {
    if (value > 0 && value < 0.0001) return "<$0.0001";
    return (value > 0 && value < 0.01 ? precise : dollars).format(value);
  }
  // No price reads as such, as $0.00 would say the calls were free.
  const costText = row => row.cost == null ? (row.unpriced ? "No price" : money(0)) : money(row.cost);
  function limit(row) {
    const box = el("div", "limit"), head = el("div", "row"), used = row.usedPercent;
    const amount = row.unlimited ? "Unlimited" : used != null ? Math.round(used) + "% used" : row.kind === "estimate" ? "Estimated" : "Usage unknown";
    head.append(el("span", "name", row.provider + " · " + row.window), el("b", null, amount));
    box.append(head);
    if (!row.unlimited && used != null) {
      const track = el("div", row.usedSince ? "track behind" : "track"), share = Math.max(0, Math.min(100, used));
      const fill = el("i", used >= 90 ? "clay" : used >= 75 ? "amber" : null);
      fill.style.width = share + "%";
      track.setAttribute("role", "meter");
      track.setAttribute("aria-label", row.provider + " " + row.window);
      track.setAttribute("aria-valuemin", "0");
      track.setAttribute("aria-valuemax", "100");
      track.setAttribute("aria-valuenow", String(share));
      track.append(fill);
      box.append(track);
    }
    const parts = [];
    if (row.kind === "estimate" && amount !== "Estimated") parts.push("Estimated.");
    if (row.usedSince) parts.push("Snapshot as of " + (row.readAt ? when(row.readAt) : "unknown") + ". More was used since.");
    if (row.used != null && row.entitlement != null) parts.push(count(row.used) + " of " + count(row.entitlement) + " used.");
    if (row.kind === "estimate") {
      parts.push("Cost " + (row.cost == null ? "unknown" : money(row.cost)) + ".");
      if (row.calls != null) parts.push(plural(row.calls, "call", "calls") + ".");
    }
    if (row.resetsAt) parts.push("Resets " + when(row.resetsAt) + ".");
    if (row.runOutAt && !row.usedSince) parts.push("At this pace it runs out " + when(row.runOutAt) + ".");
    if (row.source) parts.push("Source: " + row.source + ".");
    if (row.readAt && !row.usedSince) parts.push("Read " + when(row.readAt) + ".");
    if (parts.length) box.append(el("p", "note", parts.join(" ")));
    return box;
  }
  function tokens(row) {
    const parts = [(row.missingInput || row.missingOutput ? "At least " : "") + count(row.tokens) + " tokens"];
    if (row.unpriced) parts.push(plural(row.unpriced, "call", "calls") + " without a price");
    if (row.missingInput) parts.push(plural(row.missingInput, "call", "calls") + " without an input count");
    if (row.missingOutput) parts.push(plural(row.missingOutput, "call", "calls") + " without an output count");
    if (row.cacheWrite) parts.push(count(row.cacheWrite) + " cache write tokens");
    if (row.cacheWrite1h) parts.push(count(row.cacheWrite1h) + " one hour cache write tokens");
    if (row.reasoning) parts.push(count(row.reasoning) + " reasoning tokens");
    return parts.join(" · ");
  }
  function totals(id, rows) {
    if (!rows.length) return $(id).replaceChildren(el("p", "note", "No usage yet."));
    const sum = { cost: null, unpriced: 0, tokens: 0, missingInput: 0, missingOutput: 0 };
    const list = el("ul", "tools");
    for (const row of rows) {
      if (row.cost != null) sum.cost = (sum.cost ?? 0) + row.cost;
      for (const key of ["unpriced", "tokens", "missingInput", "missingOutput"]) sum[key] += row[key] ?? 0;
      const item = el("li"), head = el("div", "row");
      head.append(el("span", "name", row.tool), el("b", null, costText(row)));
      item.append(head, el("p", "note", tokens(row)));
      list.append(item);
    }
    $(id).replaceChildren(el("p", "big", costText(sum)), el("p", "note", tokens(sum)), list);
  }
  let last = null, busy = false;
  function load() {
    if (busy) return;
    busy = true;
    fetch("/data.json" + location.search).then(response => { if (!response.ok) throw Error(); return response.json(); }).then(data => {
      $("limits").replaceChildren(...(data.limits.length ? data.limits.map(limit) : [el("p", "note", "No limit readings yet.")]));
      totals("today", data.today);
      totals("monthly", data.monthly);
      last = clock.format(new Date());
      $("updated").textContent = "Updated " + last;
    }).catch(() => {
      if (!last) for (const id of ["limits", "today", "monthly"]) $(id).replaceChildren(el("p", "note", "Could not load usage."));
      $("updated").textContent = last ? "Could not refresh. Updated " + last : "Could not load usage.";
    }).finally(() => { busy = false; });
  }
  load();
  // A hidden tab skips its timed refresh and catches up when it is shown again.
  setInterval(() => { if (document.visibilityState !== "hidden") load(); }, 60000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") load(); });
}
// Colour values are the app's own, from desktop/app.css.
const css = [
  ':root{color-scheme:light;--paper:#F7F6F2;--surface:#FFFFFF;--ink:#1C2621;--muted:#526058;--line:#E5E3DA;--harbor:#1F4A37;--amber:#94650F;--clay:#A8481F;--track:#DDD9CE;--sans:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}',
  "@media (prefers-color-scheme: dark){:root{color-scheme:dark;--paper:#0F1512;--surface:#17201B;--ink:#E9EDE7;--muted:#A5B0A8;--line:#25312A;--harbor:#86C79F;--amber:#D9A646;--clay:#E3895F;--track:#2D3933}}",
  "*{box-sizing:border-box}",
  "body{max-width:560px;margin:0 auto;padding:20px 16px 32px;background:var(--paper);color:var(--ink);font:15px/1.5 var(--sans);-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%}",
  "header{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:2px 12px;margin-bottom:16px}",
  "h1{margin:0;font:650 22px/1.2 var(--sans);letter-spacing:-.02em}",
  "h2{margin:0 0 12px;font:620 17px/1.3 var(--sans);letter-spacing:-.015em}",
  "p{margin:0}",
  ".card{margin-bottom:14px;padding:18px;border:1px solid var(--line);border-radius:16px;background:var(--surface)}",
  ".note{color:var(--muted);font-size:13px}",
  ".row{display:flex;justify-content:space-between;align-items:baseline;gap:12px}",
  ".row .name{min-width:0;font-weight:600;overflow-wrap:anywhere}",
  ".row b{font-variant-numeric:tabular-nums;white-space:nowrap}",
  ".limit{display:flex;flex-direction:column;gap:8px;padding:14px 0;border-top:1px solid var(--line)}",
  ".limit:first-child{padding-top:0;border-top:0}",
  ".limit:last-child{padding-bottom:0}",
  ".track{height:9px;border-radius:99px;background:var(--track);overflow:hidden}",
  ".track i{display:block;width:0;height:100%;border-radius:99px;background:var(--harbor)}",
  ".track i.amber{background:var(--amber)}",
  ".track i.clay{background:var(--clay)}",
  ".track.behind i{opacity:.5}",
  ".big{font:650 34px/1.1 var(--sans);letter-spacing:-.03em;font-variant-numeric:lining-nums tabular-nums;overflow-wrap:anywhere}",
  ".big+.note{margin-top:4px}",
  ".tools{margin:14px 0 0;padding:0;list-style:none}",
  ".tools li{display:flex;flex-direction:column;gap:2px;padding:10px 0;border-top:1px solid var(--line)}",
  ".tools li:last-child{padding-bottom:0}"
].join("");
const assets = {
  "/": ["text/html; charset=utf-8", '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Usage Harbor</title><link rel="stylesheet" href="/phone.css?token=TOKEN"></head><body><header><h1>Usage Harbor</h1><p class="note" id="updated">Loading</p></header><section class="card" aria-labelledby="limits-title"><h2 id="limits-title">Limits</h2><div id="limits"><p class="note">Loading</p></div></section><section class="card" aria-labelledby="today-title"><h2 id="today-title">Today</h2><div id="today"><p class="note">Loading</p></div></section><section class="card" aria-labelledby="monthly-title"><h2 id="monthly-title">This month</h2><div id="monthly"><p class="note">Loading</p></div></section><script src="/phone.js?token=TOKEN"></script></body></html>'],
  "/phone.css": ["text/css; charset=utf-8", css],
  "/phone.js": ["text/javascript; charset=utf-8", `(${phoneScript})();`]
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
// The app's own tool names. Limit rows carry the ledger's short key (claude), which is the source's read prefix.
const toolName = id => (SOURCES.find(source => source.id === id) ?? SOURCES.find(source => source.prefix === id + ":"))?.name ?? id;
// The app's words for where a limit reading came from, as in app.js ORIGINS. Unknown values stay as they are.
const ORIGINS = { statusline: "Statusline", "claude-cache": "Cached by Claude Code", "claude-app": "Claude app", "codex-check": "Codex check", log: "Logs" };
const originName = origin => Object.hasOwn(ORIGINS, origin) ? ORIGINS[origin] : origin;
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
    limits: query.limits(db, { now }).map(({ provider, window, usedPercent, resetsAt, source, readAt, runOutAt, usedSince, kind, unlimited, used, entitlement, cost, calls }) => ({ provider: toolName(provider), window, usedPercent, resetsAt, source: originName(source), readAt, runOutAt, usedSince, kind, unlimited, used, entitlement, cost, calls })),
    today: monthlyData(db, { since: day, until: day }).monthly.map(row => ({ ...row, tool: toolName(row.tool) })),
    monthly: monthlyData(db, { since: `${day.slice(0, 7)}-01`, until: day }).monthly.map(row => ({ ...row, tool: toolName(row.tool) }))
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
