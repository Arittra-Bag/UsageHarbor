"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { start, headers } = require("../desktop/phone.cjs");

function raw(port, payload, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    let received = "";
    socket.setTimeout(timeout, () => socket.destroy(new Error("Socket did not close.")));
    socket.on("connect", () => socket.write(payload));
    socket.on("data", chunk => { received += chunk.toString("latin1"); });
    socket.on("error", error => { if (error.code !== "ECONNRESET") reject(error); });
    socket.on("close", () => resolve(received));
  });
}
function checkReply(response, status) {
  const [head] = response.split("\r\n\r\n");
  const lines = head.split("\r\n");
  assert.match(lines.shift(), new RegExp(`^HTTP/1\\.1 ${status} `));
  const found = Object.fromEntries(lines.map(line => { const i = line.indexOf(":"); return [line.slice(0, i).toLowerCase(), line.slice(i + 1).trim()]; }));
  for (const [name, value] of Object.entries(headers)) assert.equal(found[name.toLowerCase()], value);
  assert.equal(found["access-control-allow-origin"], undefined);
  assert.equal(found.connection, "close");
}

test("parser failures close without an unprotected response", async t => {
  const { server } = await start({ data: () => ({}) });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  assert.equal(await raw(port, `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nBad Header: x\r\n\r\n`), "");
  assert.equal(await raw(port, `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Large: ${"x".repeat(20000)}\r\n\r\n`), "");
});

test("expectations use fixed headers and retain request guard order", async t => {
  const { server, token } = await start({ data: () => ({ private: "must-not-appear" }) });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port, host = `127.0.0.1:${port}`;
  for (const expectation of ["100-continue", "other-expectation"]) {
    const prefix = (method, path, hostValue = host, length = 1) => `${method} ${path} HTTP/1.1\r\nHost: ${hostValue}\r\nExpect: ${expectation}\r\nContent-Length: ${length}\r\n\r\n`;
    checkReply(await raw(port, prefix("GET", `/?token=${token}`)), 417);
    checkReply(await raw(port, prefix("HEAD", `/?token=${token}`)), 417);
    checkReply(await raw(port, prefix("POST", "/unknown")), 405);
    checkReply(await raw(port, prefix("GET", "/unknown")), 404);
    checkReply(await raw(port, prefix("GET", "/")), 403);
    checkReply(await raw(port, prefix("GET", "/", "bad.example")), 421);
    checkReply(await raw(port, prefix("POST", "/unknown", host, 1025)), 405);
    checkReply(await raw(port, prefix("GET", "/", host, 1025)), 403);
    checkReply(await raw(port, prefix("GET", `/?token=${token}`, host, 1025)), 413);
    const pipelined = await raw(port, prefix("GET", `/?token=${token}`) + `xGET /data.json?token=${token} HTTP/1.1\r\nHost: ${host}\r\n\r\n`);
    checkReply(pipelined, 417);
    assert.equal((pipelined.match(/HTTP\/1\.1 /g) ?? []).length, 1);
    assert.doesNotMatch(pipelined, /must-not-appear/);
  }
});

test("oversized bodies still pass request guards before the size response", async t => {
  const { server, token } = await start({ data: () => ({ private: "must-not-appear" }) });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port, host = `127.0.0.1:${port}`;
  const request = (method, path, hostValue = host) => `${method} ${path} HTTP/1.1\r\nHost: ${hostValue}\r\nContent-Length: 1025\r\n\r\n${"x".repeat(1025)}`;
  for (const [method, path, hostValue, status] of [
    ["GET", "/", host, 403], ["GET", "/", "bad.example", 421],
    ["POST", "/unknown", host, 405], ["GET", "/unknown", host, 404],
    ["GET", `/?token=${token}`, host, 413]
  ]) {
    const response = await raw(port, request(method, path, hostValue));
    checkReply(response, status);
    assert.doesNotMatch(response, /must-not-appear/);
  }
});

test("incomplete headers and bodies time out without unprotected replies", { timeout: 70000 }, async t => {
  const { server, token } = await start({ data: () => ({}) });
  t.after(() => new Promise(resolve => server.close(resolve)));
  server.headersTimeout = 50;
  server.requestTimeout = 100;
  const port = server.address().port;
  const replies = await Promise.all([
    raw(port, `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Incomplete:`, 65000),
    raw(port, `GET /?token=${token} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Length: 2\r\n\r\nx`, 65000)
  ]);
  assert.deepEqual(replies, ["", ""]);
});

test("a malformed pipelined request cannot append an error to a prior reply", async t => {
  const { server, token } = await start({ data: () => ({ ok: true }) });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const response = await new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    let received = "", sentMalformed = false;
    socket.setTimeout(5000, () => socket.destroy(new Error("Socket did not close.")));
    socket.on("connect", () => socket.write(`GET /data.json?token=${token} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`));
    socket.on("data", chunk => {
      received += chunk.toString("latin1");
      if (!sentMalformed && received.includes("\r\n\r\n")) {
        sentMalformed = true;
        socket.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nBad Header: x\r\n\r\n`);
      }
    });
    socket.on("error", error => { if (error.code !== "ECONNRESET") reject(error); });
    socket.on("close", () => resolve(received));
  });
  assert.match(response, /^HTTP\/1\.1 200 /);
  assert.equal((response.match(/HTTP\/1\.1 /g) ?? []).length, 1);
  assert.match(response, /\{"ok":true\}/);
  for (const [name, value] of Object.entries(headers)) assert.ok(response.toLowerCase().includes(`${name.toLowerCase()}: ${value.toLowerCase()}\r\n`));
});
