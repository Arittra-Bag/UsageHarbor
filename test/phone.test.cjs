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
