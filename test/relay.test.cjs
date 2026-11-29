'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startRelay } = require('../desktop/relay.cjs');

async function fixture(t, handler) {
  const upstream = http.createServer(handler);
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const records = [];
  const seen = [];
  const relay = await startRelay({
    getKey: () => 'upstream-secret',
    getClientToken: (token) => token === 'client-token' ? 'editor' : null,
    onRecord: (record) => records.push(record),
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

test('restricts hosts, origins, credentials, methods, and exact paths', async (t) => {
  const { relay, seen } = await fixture(t, (_req, res) => res.end('{}'));
  assert.equal(relay.address().address, '127.0.0.1');
  assert.equal((await call(relay, '/v1/models', { headers: { host: 'attacker.example' } })).status, 403);
  assert.equal((await call(relay, '/v1/models', { headers: { origin: 'http://localhost' } })).status, 403);
  assert.equal((await call(relay, '/v1/models', { headers: { authorization: 'Bearer upstream-secret' } })).status, 401);
  assert.equal((await call(relay, '/v1/models?x=1')).status, 404);
  assert.equal((await call(relay, '/v1/models', { method: 'POST' })).status, 405);
  assert.equal((await call(relay, '/v1/responses', { method: 'POST', body: 'bad' })).status, 400);
  assert.equal(seen.length, 0);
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
