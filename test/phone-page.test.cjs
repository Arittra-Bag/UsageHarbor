"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const http = require("node:http");
const phone = require("../desktop/phone.cjs");
const query = require("../desktop/query.cjs");

test("phone page selects current periods and omits private limit fields", () => {
  const originalMonthly = query.monthly, originalLimits = query.limits;
  const ranges = [];
  query.monthly = (db, range) => { ranges.push(range); return [{ month: "2026-06", tool: "sample", cost: 1, tokens: 3, unpriced: 0, partial: false, session: "secret-session" }]; };
  query.limits = () => [{ provider: "sample", account: "secret@example.test", window: "5 hour", usedPercent: 50, resetsAt: "2026-06-16T00:00:00Z", source: "local", readAt: null, runOutAt: null }];
  try {
    const result = phone.pageData({}, new Date(2026, 5, 15, 12));
    assert.deepEqual(ranges, [{ since: "2026-06-15", until: "2026-06-15" }, { since: "2026-06-01", until: "2026-06-15" }]);
    assert.equal(result.today[0].tokens, 3);
    assert.equal(result.monthly[0].cost, 1);
    assert.equal(result.limits[0].usedPercent, 50);
    assert.doesNotMatch(JSON.stringify(result), /secret/);
  } finally { query.monthly = originalMonthly; query.limits = originalLimits; }
});

test("phone page renders untrusted values as text in three sections", async t => {
  const running = await phone.start({ data: () => ({}) });
  t.after(() => new Promise(resolve => running.server.close(resolve)));
  const get = path => new Promise((resolve, reject) => http.get(`http://127.0.0.1:${running.server.address().port}${path}?token=${running.token}`, res => { let body = ""; res.on("data", c => body += c); res.on("end", () => resolve(body)); }).on("error", reject));
  const html = await get("/");
  for (const id of ["limits", "today", "monthly"]) assert.match(html, new RegExp(`id="${id}"`));
  const nodes = Object.fromEntries(["limits", "today", "monthly"].map(id => [id, { textContent: "" }]));
  const script = await get("/phone.js");
  const payload = { limits: [{ provider: "<img src=x onerror=alert(1)>" }], today: [{ tool: "today" }], monthly: [{ tool: "month" }] };
  vm.runInNewContext(script, { fetch: async () => ({ ok: true, json: async () => payload }), location: { search: "?token=test" }, document: { getElementById: id => nodes[id] } });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(nodes.limits.textContent, /<img/);
  assert.match(nodes.today.textContent, /today/);
  assert.match(nodes.monthly.textContent, /month/);
});

test("phone switch describes shared limits, totals and unencrypted connection", () => {
  const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "../desktop/index.html"), "utf8");
  const label = html.match(/<label class="line">[^\n]*id="phone-view"[^\n]*<\/label>/)?.[0] ?? "";
  assert.match(label, /individual limit readings/i);
  assert.match(label, /today(?:'s)? and (?:this )?month/i);
  assert.match(label, /unencrypted/i);
});

test("phone limits retain snapshot, unlimited and estimate meaning", async t => {
  const originalLimits = query.limits, originalMonthly = query.monthly;
  query.monthly = () => [];
  query.limits = () => [
    { provider: "sample", account: "private@example.test", window: "five hour", kind: "actual", usedPercent: 70, usedSince: true, readAt: "2026-06-15T10:00:00Z" },
    { provider: "sample", account: "private@example.test", window: "month", kind: "actual", usedPercent: null, unlimited: true, used: 42, entitlement: 300 },
    { provider: "sample", account: "private@example.test", window: "five hour", kind: "estimate", cost: 1.5, calls: 3 }
  ];
  let payload;
  try { payload = phone.pageData({}, new Date(2026, 5, 15, 12)); }
  finally { query.limits = originalLimits; query.monthly = originalMonthly; }
  assert.deepEqual(payload.limits.map(row => [row.usedSince, row.unlimited, row.kind, row.cost, row.calls, row.used, row.entitlement]), [
    [true, undefined, "actual", undefined, undefined, undefined, undefined],
    [undefined, true, "actual", undefined, undefined, 42, 300],
    [undefined, undefined, "estimate", 1.5, 3, undefined, undefined]
  ]);
  assert.doesNotMatch(JSON.stringify(payload), /private@example/);
  const running = await phone.start({ data: () => payload });
  t.after(() => new Promise(resolve => running.server.close(resolve)));
  const script = await new Promise((resolve, reject) => http.get(`http://127.0.0.1:${running.server.address().port}/phone.js?token=${running.token}`, res => { let body = ""; res.on("data", c => body += c); res.on("end", () => resolve(body)); }).on("error", reject));
  const nodes = Object.fromEntries(["limits", "today", "monthly"].map(id => [id, { textContent: "" }]));
  vm.runInNewContext(script, { fetch: async () => ({ ok: true, json: async () => payload }), location: { search: "?token=test" }, document: { getElementById: id => nodes[id] } });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(nodes.limits.textContent, /snapshot.*more.*used since/i);
  assert.match(nodes.limits.textContent, /unlimited/i);
  assert.match(nodes.limits.textContent, /estimated/i);
  assert.match(nodes.limits.textContent, /1\.5/);
  assert.match(nodes.limits.textContent, /3 calls/i);
});

test("phone switch waits for a network and never asks main to share on none", () => {
  const { page, APP } = require("./page.cjs");
  const stub = page();
  stub.window.phoneQr = require("../desktop/phone-qr.js").phoneQr;
  vm.runInNewContext(APP, stub.window, { filename: "app.js" });
  const network = { name: "en0", address: "192.168.1.3", netmask: "255.255.255.0" };
  stub.window.app.state = { settings: {}, phoneInterfaces: [network], phone: null };
  stub.window.app.renderSettings();
  const toggle = stub.get("phone-view"), picker = stub.get("phone-interface");
  assert.equal(toggle.disabled, true);
  assert.equal(stub.get("phone-link").textContent, "Choose a network first.");
  picker.value = JSON.stringify([network.name, network.address, network.netmask]);
  for (const listener of picker.listeners.change) listener({ target: picker });
  assert.equal(toggle.disabled, false);
  assert.equal(stub.get("phone-link").textContent, "Phone view is off.");
  // While sharing, the switch stays live so it can be turned off, and the picker is locked.
  stub.window.app.state = { settings: {}, phoneInterfaces: [network], phone: { url: "http://192.168.1.3:1/?token=x" } };
  stub.window.app.renderSettings();
  assert.equal(toggle.disabled, false);
  assert.equal(picker.disabled, true);
  const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "../desktop/index.html"), "utf8");
  assert.match(html, /<span class="select"><select id="phone-interface">/);
  assert.match(html, /id="phone-view"[^>]*\bdisabled\b/);
});
