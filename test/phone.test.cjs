"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { start, headers } = require("../desktop/phone.cjs");

function request(server, path, method = "GET", host) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: server.address().port, path, method, headers: host ? { host } : {} }, res => {
      let body = ""; res.on("data", chunk => { body += chunk; }); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject); req.end();
  });
}
test("phone server checks host, method, path and token on a real socket", async t => {
  const running = await start({ data: () => ({ total: 2 }) });
  t.after(() => running.server.close());
  const { server, token } = running;
  const suffix = `?token=${token}`;
  assert.equal((await request(server, "/", "GET", "bad.example")).status, 421);
  assert.equal((await request(server, "/", "POST")).status, 405);
  assert.equal((await request(server, "/other")).status, 404);
  assert.equal((await request(server, "/")).status, 403);
  assert.equal((await request(server, "/phone.js")).status, 403);
  const result = await request(server, "/data.json" + suffix);
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(result.body), { total: 2 });
  for (const [key, value] of Object.entries(headers)) assert.equal(result.headers[key.toLowerCase()], value);
  assert.equal(result.headers["access-control-allow-origin"], undefined);
  const head = await request(server, "/data.json" + suffix, "HEAD");
  assert.equal(head.status, 200); assert.equal(head.body, "");
});
test("phone server applies rate, host, method, path and token checks in order", async t => {
  const { server } = await start({ data: () => ({}) });
  t.after(() => server.close());
  assert.equal((await request(server, "/unknown", "POST", "bad.example")).status, 421);
  assert.equal((await request(server, "/unknown", "POST")).status, 405);
  assert.equal((await request(server, "/unknown")).status, 404);
  assert.equal((await request(server, "/")).status, 403);
  for (let i = 0; i < 116; i++) await request(server, "/");
  assert.equal((await request(server, "/unknown", "POST", "bad.example")).status, 429);
});

test("phone server rotates tokens and stops listening", async () => {
  const first = await start({ data: () => ({}) });
  const token = first.token;
  await new Promise(resolve => first.server.close(resolve));
  const second = await start({ data: () => ({}) });
  try {
    assert.notEqual(second.token, token);
    assert.match(second.token, /^[0-9a-f]{64}$/);
    assert.equal((await request(second.server, `/?token=${token}`)).status, 403);
    assert.equal((await request(second.server, `/x/../?token=${second.token}`)).status, 404);
  } finally { await new Promise(resolve => second.server.close(resolve)); }
});
test("phone server caps request bodies and rate limits clients", async t => {
  const { server, token } = await start({ data: () => ({}) });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const oversized = await new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: server.address().port, path: `/?token=${token}`, method: "GET", headers: { "content-length": 1025 } }, res => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
    req.on("error", reject); req.end("x".repeat(1025));
  });
  assert.equal(oversized, 413);
  for (let i = 0; i < 120; i++) await request(server, `/?token=${token}`);
  assert.equal((await request(server, `/?token=${token}`)).status, 429);
});

test("phone QR decodes with the platform detector", { skip: process.platform !== "darwin" }, () => {
  const { mkdtempSync, writeFileSync, rmSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { join } = require("node:path");
  const { execFileSync } = require("node:child_process");
  const { phoneQr } = require("../desktop/phone-qr.js");
  const dir = mkdtempSync(join(tmpdir(), "phone-qr-"));
  try {
    const swift = join(dir, "decode.swift");
    writeFileSync(swift, 'import Foundation\nimport CoreImage\nlet image = CIImage(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))!\nlet detector = CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])!\nfor item in detector.features(in: image) { if let qr = item as? CIQRCodeFeature, let message = qr.messageString { print(message) } }\n');
    for (const value of ["http://127.0.0.1:1/?token=" + "ab".repeat(32), "http://192.168.100.100:54321/?token=" + "ab".repeat(32), "x".repeat(134)]) {
      const matrix = phoneQr(value), size = 49 * 8;
      let pgm = `P2\n${size} ${size}\n255\n`;
      for (let y = 0; y < size; y++) {
        const row = [];
        for (let x = 0; x < size; x++) {
          const px = Math.floor(x / 8) - 4, py = Math.floor(y / 8) - 4;
          row.push(px >= 0 && py >= 0 && px < 41 && py < 41 && matrix[py][px] ? 0 : 255);
        }
        pgm += row.join(" ") + "\n";
      }
      const image = join(dir, "qr.pgm"); writeFileSync(image, pgm);
      const decoded = execFileSync("/usr/bin/swift", [swift, image], { env: { ...process.env, HOME: dir, USERPROFILE: dir }, encoding: "utf8" }).trim();
      assert.equal(decoded, value);
    }
    assert.throws(() => phoneQr("x".repeat(135)), /too long/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("phone view offers valid private interfaces and restricts peers to the subnet", () => {
  const { localInterfaces, peerAllowed } = require("../desktop/phone.cjs");
  const item = (address, netmask = "255.255.255.0") => ({ address, netmask, family: "IPv4", internal: false });
  assert.deepEqual(localInterfaces({ public: [item("8.8.8.8")], bad: [item("10.1.2.3", "255.0.255.0")] }), []);
  assert.deepEqual(localInterfaces({ "Wireless Network Connection": [item("192.168.1.3")], "Wi-Fi": [item("10.1.2.3", "255.0.0.0")], utun0: [item("10.5.6.7")] }), [
    { name: "Wireless Network Connection", address: "192.168.1.3", netmask: "255.255.255.0" },
    { name: "Wi-Fi", address: "10.1.2.3", netmask: "255.0.0.0" },
    { name: "utun0", address: "10.5.6.7", netmask: "255.255.255.0" }
  ]);
  assert.equal(peerAllowed("10.200.3.4", "10.1.2.3", "255.0.0.0"), true);
  assert.equal(peerAllowed("192.168.5.20", "192.168.5.10", "255.255.255.0"), true);
  assert.equal(peerAllowed("192.168.6.20", "192.168.5.10", "255.255.255.0"), false);
  assert.equal(peerAllowed("8.8.8.8", "10.1.2.3", "0.0.0.0"), false);
  assert.equal(peerAllowed("::1", "192.168.5.10", "255.255.255.0"), false);
  assert.throws(() => start({ address: "8.8.8.8", netmask: "255.255.255.0", data: () => ({}) }), /Invalid local/);
});

test("phone view accepts subnet masks from /8 to /30 only", () => {
  const { localInterfaces, peerAllowed } = require("../desktop/phone.cjs");
  const item = netmask => ({ address: "10.1.2.3", netmask, family: "IPv4", internal: false });
  for (const mask of ["0.0.0.0", "254.0.0.0", "255.255.255.254", "255.255.255.255"]) {
    assert.deepEqual(localInterfaces({ test: [item(mask)] }), []);
    assert.equal(peerAllowed("10.2.3.4", "10.1.2.3", mask), false);
    assert.throws(() => start({ address: "10.1.2.3", netmask: mask, data: () => ({}) }), /Invalid local/);
  }
  assert.equal(localInterfaces({ test: [item("255.0.0.0")] }).length, 1);
  assert.equal(localInterfaces({ test: [item("255.255.255.252")] }).length, 1);
  assert.equal(peerAllowed("10.2.3.4", "10.1.2.3", "255.0.0.0"), true);
});

test("phone view rejects a peer outside its allowed subnet on a socket", async t => {
  const { server, token } = await start({ data: () => ({}) });
  t.after(() => server.close());
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", localAddress: "127.0.0.2", port: server.address().port, path: `/?token=${token}` }, res => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
    req.on("error", error => error.code === "EADDRNOTAVAIL" ? resolve(null) : reject(error)); req.end();
  });
  if (status === null) return t.skip("The second loopback address is not assigned.");
  assert.equal(status, 403);
});
