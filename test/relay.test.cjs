'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { startRelay, readUsageFromTail } = require('../desktop/relay.cjs');

async function fixture(t, handler, allow) {
  const upstream = http.createServer(handler);
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const records = [];
  const seen = [];
  const relay = await startRelay({
    getKey: () => 'upstream-secret',
    getClientToken: (token) => token === 'client-token' ? 'editor' : null,
    onRecord: (record) => records.push(record),
    ...(allow && { allow }),
    port: 0,
    request: (options, callback) => {
      seen.push(options);
      return http.request({ ...options, protocol: 'http:', hostname: '127.0.0.1', port: upstream.address().port }, callback);
    },
  });
  t.after(async () => {
    await Promise.all([new Promise((resolve) => relay.close(resolve)), new Promise((resolve) => upstream.close(resolve))]);
  });
  return { relay, records, seen };
}

function call(relay, path, { method = 'GET', body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: relay.address().port, path, method, headers: { authorization: 'Bearer client-token', ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('restricts hosts, origins, credentials, methods, and paths', async (t) => {
  const { relay, seen } = await fixture(t, (_req, res) => res.end('{}'));
  assert.equal(relay.address().address, '127.0.0.1');
  assert.equal((await call(relay, '/v1/models', { headers: { host: 'attacker.example' } })).status, 403);
  assert.equal((await call(relay, '/v1/models', { headers: { origin: 'http://localhost' } })).status, 403);
  assert.equal((await call(relay, '/v1/models', { headers: { authorization: 'Bearer upstream-secret' } })).status, 401);
  for (const path of ['/v1', '/v2/models', '/v1//models', '/v1/../v1/models', '/v1/./models', '/v1/files%2F..', '/v1/:x/../models', '/v1/organization', '/v1/organization/costs']) {
    assert.equal((await call(relay, path)).status, 404, path);
  }
  assert.equal((await call(relay, '/v1/models', { method: 'PUT' })).status, 405);
  assert.equal((await call(relay, '/v1/responses', { method: 'POST', body: 'bad' })).status, 400);
  assert.equal(seen.length, 0);
});

test('passes other /v1 calls through unmetered with their query', async (t) => {
  const upstream = [];
  const { relay, records, seen } = await fixture(t, (req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      upstream.push({ method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], body: Buffer.concat(chunks).toString() });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'resp_1', model: 'm', usage: { input_tokens: 50, output_tokens: 9 } }));
    });
  });
  const retrieved = await call(relay, '/v1/responses/resp_1?include=reasoning.encrypted_content');
  assert.equal(retrieved.status, 200);
  assert.equal(JSON.parse(retrieved.body).usage.input_tokens, 50);
  const multipart = '--b\r\ncontent-disposition: form-data; name="purpose"\r\n\r\nbatch\r\n--b--\r\n';
  await call(relay, '/v1/files', { method: 'POST', body: multipart, headers: { 'content-type': 'multipart/form-data; boundary=b' } });
  await call(relay, '/v1/files/file-1', { method: 'DELETE' });
  await call(relay, '/v1/models?limit=5');
  await call(relay, '/v1/models/ft:gpt-4o-mini:acemeco:suffix:abc123', { method: 'DELETE' });
  assert.deepEqual(seen.map((options) => options.path), ['/v1/responses/resp_1?include=reasoning.encrypted_content', '/v1/files', '/v1/files/file-1', '/v1/models?limit=5', '/v1/models/ft:gpt-4o-mini:acemeco:suffix:abc123']);
  assert.ok(upstream.every((entry) => entry.auth === 'Bearer upstream-secret'));
  assert.equal(upstream[1].body, multipart);
  assert.equal(upstream[1].type, 'multipart/form-data; boundary=b');
  assert.equal(upstream[2].method, 'DELETE');
  assert.equal(upstream[4].method, 'DELETE');
  assert.deepEqual(records.map((record) => [record.endpoint, record.status, record.input, record.output]), [
    ['/v1/responses/resp_1', 200, null, null],
    ['/v1/files', 200, null, null],
    ['/v1/files/file-1', 200, null, null],
    ['/v1/models', 200, null, null],
    ['/v1/models/ft:gpt-4o-mini:acemeco:suffix:abc123', 200, null, null],
  ]);
});

test('injects upstream key and records JSON usage without request content', async (t) => {
  let upstreamHeaders;
  const { relay, records, seen } = await fixture(t, (req, res) => {
    upstreamHeaders = req.headers;
    req.resume();
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ model: 'actual-model', usage: { prompt_tokens: 12, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 4 }, completion_tokens_details: { reasoning_tokens: 2 } } }));
  });
  const result = await call(relay, '/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'requested', messages: [{ content: 'private text' }] }), headers: { cookie: 'private', 'content-type': 'application/json', 'openai-project': 'fake-client-project' } });
  assert.equal(result.status, 201);
  assert.equal(upstreamHeaders.authorization, 'Bearer upstream-secret');
  assert.equal(upstreamHeaders.cookie, undefined);
  assert.equal(upstreamHeaders['openai-project'], undefined);
  assert.equal(seen[0].hostname, 'api.openai.com');
  assert.equal(seen[0].protocol, 'https:');
  assert.equal(records.length, 1);
  assert.deepEqual({ ...records[0], at: 'time', milliseconds: 0 }, { at: 'time', client: 'editor', endpoint: '/v1/chat/completions', model: 'actual-model', status: 201, milliseconds: 0, input: 12, cached: 4, output: 5, reasoning: 2 });
  assert.ok(!JSON.stringify(records).includes('private text'));
});

test('forwards SSE unchanged and extracts response usage across chunks', async (t) => {
  const payload = 'data: {"type":"response.completed","response":{"model":"m","usage":{"input_tokens":9,"output_tokens":3,"input_tokens_details":{"cached_tokens":2},"output_tokens_details":{"reasoning_tokens":1}}}}\n\ndata: [DONE]\n\n';
  const { relay, records } = await fixture(t, (req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(payload.slice(0, 40));
    setImmediate(() => res.end(payload.slice(40)));
  });
  const result = await call(relay, '/v1/responses', { method: 'POST', body: '{"model":"m","stream":true}' });
  assert.equal(result.body, payload);
  assert.deepEqual([records[0].input, records[0].cached, records[0].output, records[0].reasoning], [9, 2, 3, 1]);
});

test('preserves error status and leaves unavailable usage unknown', async (t) => {
  const { relay, records } = await fixture(t, (req, res) => { req.resume(); res.writeHead(429, { 'content-type': 'application/json' }); res.end('{"error":{"message":"rate limited"}}'); });
  const result = await call(relay, '/v1/embeddings', { method: 'POST', body: '{"model":"m","input":"secret"}' });
  assert.equal(result.status, 429);
  assert.deepEqual([records[0].input, records[0].cached, records[0].output, records[0].reasoning], [null, null, null, null]);
});

test('reads usage from the tail of a response larger than the buffer', async (t) => {
  // About 2.5 MB of vectors, then model and usage, like a large embeddings batch.
  const vectors = Array.from({ length: 180 }, (_, index) => ({ object: 'embedding', index, embedding: Array(1536).fill(0.012345) }));
  const body = JSON.stringify({ object: 'list', data: vectors, model: 'text-embedding-3-small', usage: { prompt_tokens: 4096, total_tokens: 4096 } });
  assert.ok(body.length > 2 * 1024 * 1024);
  const { relay, records } = await fixture(t, (req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
  });
  const result = await call(relay, '/v1/embeddings', { method: 'POST', body: '{"model":"text-embedding-3-small","input":["a"]}' });
  assert.equal(result.body.length, body.length);
  assert.deepEqual([records[0].model, records[0].input, records[0].output], ['text-embedding-3-small', 4096, null]);
});

test('reads usage from an oversized response.completed event', async (t) => {
  const created = { type: 'response.created', response: { model: 'gpt-test', usage: null } };
  // Large instructions and tools are repeated in the completed response before usage.
  const completed = { type: 'response.completed', response: { model: 'gpt-test', instructions: 'x'.repeat(400 * 1024),
    output: [{ type: 'message', content: [{ type: 'output_text', text: 'decoy "usage": {"input_tokens": 1}' }] }],
    usage: { input_tokens: 120000, input_tokens_details: { cached_tokens: 100000 }, output_tokens: 900, output_tokens_details: { reasoning_tokens: 300 } } } };
  const payload = `event: response.created\ndata: ${JSON.stringify(created)}\n\nevent: response.completed\ndata: ${JSON.stringify(completed)}\n\n`;
  const { relay, records } = await fixture(t, (req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (let i = 0; i < payload.length; i += 16384) res.write(payload.slice(i, i + 16384));
    res.end();
  });
  const result = await call(relay, '/v1/responses', { method: 'POST', body: '{"model":"gpt-test","stream":true}' });
  assert.equal(result.body, payload);
  assert.deepEqual([records[0].model, records[0].input, records[0].cached, records[0].output, records[0].reasoning], ['gpt-test', 120000, 100000, 900, 300]);
});

test('tail parsing ignores escaped usage text and damaged tails', () => {
  const record = { model: null, input: null, cached: null, output: null, reasoning: null };
  readUsageFromTail('"text":"say \\"usage\\": {\\"input_tokens\\": 9}"}],"model":"m-1","usage":{"input_tokens":5,"output_tokens":2}}', record);
  assert.deepEqual([record.model, record.input, record.output], ['m-1', 5, 2]);
  // Response metadata comes after usage and holds strings, including keys or values such as "usage" and "model".
  const withMetadata = { model: null, input: null, cached: null, output: null, reasoning: null };
  readUsageFromTail('"text":"hi"}]}],"usage":{"input_tokens":7,"output_tokens":3},"metadata":{"tag":"usage","model":"wrong"}}', withMetadata, '{"id":"resp_1","model":"gpt-real","output":[');
  assert.deepEqual([withMetadata.model, withMetadata.input, withMetadata.output], ['gpt-real', 7, 3]);
  const noHead = { model: null, input: null, cached: null, output: null, reasoning: null };
  readUsageFromTail('"usage":{"input_tokens":7,"output_tokens":3},"metadata":{"model":"wrong"}}', noHead);
  assert.deepEqual([noHead.model, noHead.input], [null, 7]);
  const damaged = { model: null, input: null, cached: null, output: null, reasoning: null };
  readUsageFromTail('"usage":{"input_tokens":5,"output_', damaged);
  assert.equal(damaged.input, null);
});

test('answers 413 to an oversized upload and lets the client read it', { timeout: 15000 }, async (t) => {
  const { relay, records, seen } = await fixture(t, (req, res) => { req.resume(); res.end('{}'); });
  // Any transport error fails the test: closing with unread upload bytes sends a reset on Windows.
  const result = await call(relay, '/v1/responses', { method: 'POST', body: Buffer.alloc(11 * 1024 * 1024, 32) });
  assert.equal(result.status, 413);
  assert.equal(seen.length, 0);
  assert.deepEqual(records.map((record) => record.status), [413]);
});

for (const connection of ['keep-alive', 'close']) test(`keeps draining past 10 MB and cuts the upload off after 20 MB (Connection: ${connection})`, { timeout: 20000 }, async (t) => {
  const { relay, records, seen } = await fixture(t, (req, res) => { req.resume(); res.end('{}'); });
  const mib = 1024 * 1024;
  // A raw socket never closes by itself, so any close here comes from the relay.
  const socket = net.connect(relay.address().port, '127.0.0.1');
  await new Promise((resolve) => socket.once('connect', resolve));
  let reply = '';
  let written = 0;
  let answeredAt = null;
  let closedAt = null;
  socket.on('data', (data) => { reply += data; if (answeredAt === null && reply.includes('\r\n\r\n')) answeredAt = written; });
  socket.on('close', () => { closedAt = written; });
  socket.on('error', () => {});
  socket.write(`POST /v1/responses HTTP/1.1\r\nHost: 127.0.0.1:${relay.address().port}\r\nAuthorization: Bearer client-token\r\n` +
    `Content-Type: application/json\r\nContent-Length: ${30 * mib}\r\nConnection: ${connection}\r\n\r\n`);
  for (let i = 0; i < 26 && closedAt === null; i++) {
    await new Promise((resolve) => socket.write(Buffer.alloc(mib, 32), resolve));
    written += mib;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  // Close our side before asserting, so a failure cannot leave the relay waiting on this socket.
  socket.destroy();
  assert.match(reply, /^HTTP\/1\.1 413 /);
  assert.ok(answeredAt !== null && answeredAt <= 12 * mib, `answered after ${answeredAt === null ? 'never' : answeredAt / mib} MiB`);
  assert.ok(closedAt !== null && closedAt > 20 * mib, `closed after ${closedAt === null ? 'never' : closedAt / mib} MiB`);
  assert.equal(seen.length, 0);
  assert.deepEqual(records.map((record) => record.status), [413]);
});

test('refuses billable calls with 429 when allow returns a message', async (t) => {
  const asked = [];
  const { relay, records, seen } = await fixture(t, (req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); },
    (client) => { asked.push(client); return 'Daily cap reached.'; });
  const refused = await call(relay, '/v1/responses', { method: 'POST', body: '{"model":"m"}' });
  assert.equal(refused.status, 429);
  assert.equal(refused.headers['x-should-retry'], 'false');
  assert.deepEqual(JSON.parse(refused.body).error, { message: 'Daily cap reached.', type: 'insufficient_quota', param: null, code: 'usage_harbor_budget' });
  // Unmetered passthrough calls are not checked against the cap.
  const listed = await call(relay, '/v1/models');
  assert.equal(listed.status, 200);
  assert.deepEqual(asked, ['editor']);
  assert.equal(seen.length, 1);
  assert.deepEqual(records.map((record) => [record.endpoint, record.status]), [['/v1/responses', 429], ['/v1/models', 200]]);
});

test('a failing budget check lets the call through and reports the error', async (t) => {
  const { relay, records } = await fixture(t, (req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); },
    () => { throw new Error('ledger unavailable'); });
  const errors = [];
  relay.on('recordError', (error) => errors.push(error.message));
  const result = await call(relay, '/v1/responses', { method: 'POST', body: '{"model":"m"}' });
  assert.equal(result.status, 200);
  assert.deepEqual(errors, ['ledger unavailable']);
  assert.equal(records[0].status, 200);
});

test('reads the response model from the head of an oversized body, not from metadata', async (t) => {
  const body = JSON.stringify({ id: 'resp_1', object: 'response', model: 'gpt-real', output: [{ type: 'message', content: [{ type: 'output_text', text: 'y'.repeat(3 * 1024 * 1024) }] }],
    usage: { input_tokens: 11, output_tokens: 800000 }, metadata: { tag: 'usage', model: 'wrong' } });
  const { relay, records } = await fixture(t, (req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'application/json' }); res.end(body); });
  await call(relay, '/v1/responses', { method: 'POST', body: '{"model":"gpt-real"}' });
  assert.deepEqual([records[0].model, records[0].input, records[0].output], ['gpt-real', 11, 800000]);
});
