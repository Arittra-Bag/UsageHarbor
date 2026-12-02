'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { startRelay, readUsageFromTail } = require('../desktop/relay.cjs');
const { createPricer } = require('../desktop/pricing.cjs');

// Fixture keys are built from parts so secret scanners never mistake them for real ones.
const KEY = ['sk', 'caller', 'fixture', 'a1b2'].join('-');
const ANTHROPIC_KEY = ['sk', 'ant', 'fixture', '9876'].join('-');

// handler serves every upstream host, or handlers maps a hostname to its own stub server.
async function fixture(t, handler, allow) {
  const handlers = typeof handler === 'function' ? { 'api.openai.com': handler, 'api.anthropic.com': handler } : handler;
  const ports = {};
  const servers = [];
  for (const [host, serve] of Object.entries(handlers)) {
    const upstream = http.createServer(serve);
    await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    ports[host] = upstream.address().port;
    servers.push(upstream);
  }
  const records = [];
  const seen = [];
  const relay = await startRelay({
    onRecord: (record) => records.push(record),
    ...(allow && { allow }),
    port: 0,
    request: (options, callback) => {
      seen.push(options);
      return http.request({ ...options, protocol: 'http:', hostname: '127.0.0.1', port: ports[options.hostname] }, callback);
    },
  });
  t.after(async () => {
    await Promise.all([relay, ...servers].map((server) => new Promise((resolve) => server.close(resolve))));
  });
  return { relay, records, seen };
}

function call(relay, path, { method = 'GET', body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: relay.address().port, path, method, headers: { authorization: `Bearer ${KEY}`, ...headers } }, (res) => {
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
  for (const path of ['/v1', '/v2/models', '/v1//models', '/v1/../v1/models', '/v1/./models', '/v1/files%2F..', '/v1/:x/../models', '/v1/organization', '/v1/organization/costs',
    '/anthropic', '/anthropic/v1', '/anthropic/v2/messages', '/anthropic/anthropic/v1/messages', '/anthropic/v1/../messages', '/anthropic/v1/organizations/usage_report/messages', '/anthropicv1/messages']) {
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
      upstream.push({ method: req.method, url: req.url, auth: req.headers.authorization, encoding: req.headers['accept-encoding'], type: req.headers['content-type'], body: Buffer.concat(chunks).toString() });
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
  assert.ok(upstream.every((entry) => entry.auth === `Bearer ${KEY}` && entry.encoding === 'identity'));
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

test('forwards the caller key and headers and records JSON usage without request content', async (t) => {
  let upstreamHeaders;
  const { relay, records, seen } = await fixture(t, (req, res) => {
    upstreamHeaders = req.headers;
    req.resume();
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'chatcmpl-abc123', model: 'actual-model', usage: { prompt_tokens: 12, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 4 }, completion_tokens_details: { reasoning_tokens: 2 } } }));
  });
  const result = await call(relay, '/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'requested', messages: [{ content: 'private text' }] }),
    headers: { cookie: 'private', 'content-type': 'application/json', 'openai-project': 'proj_1', 'accept-encoding': 'gzip, br', 'user-agent': 'OpenAI/Python 2.8.1', 'x-usage-harbor-client': ' ' } });
  assert.equal(result.status, 201);
  assert.equal(upstreamHeaders.authorization, `Bearer ${KEY}`);
  assert.equal(upstreamHeaders.cookie, undefined);
  assert.equal(upstreamHeaders['openai-project'], 'proj_1');
  assert.equal(upstreamHeaders['accept-encoding'], 'identity');
  assert.equal(upstreamHeaders['user-agent'], 'OpenAI/Python 2.8.1');
  assert.equal(upstreamHeaders['x-usage-harbor-client'], undefined);
  assert.equal(seen[0].hostname, 'api.openai.com');
  assert.equal(seen[0].protocol, 'https:');
  assert.equal(seen[0].headers.host, 'api.openai.com');
  assert.equal(records.length, 1);
  assert.deepEqual({ ...records[0], at: 'time', milliseconds: 0 }, {
    source: 'relay', extId: 'chatcmpl-abc123', at: 'time', provider: 'openai', model: 'actual-model', client: 'Python (OpenAI SDK)',
    project: null, branch: null, session: null, endpoint: '/v1/chat/completions', status: 201, milliseconds: 0,
    input: 12, cached: 4, cacheWrite: null, cacheWrite1h: null, output: 5, reasoning: 2, speed: null, geo: null,
    keyHint: '\u2026a1b2', knownCost: null });
  assert.ok(!JSON.stringify(records).includes('private text'));
  assert.ok(!JSON.stringify(records).includes(KEY));
});

test('forwards SSE unchanged and extracts response usage across chunks', async (t) => {
  const payload = 'data: {"type":"response.completed","response":{"id":"resp_42","model":"m","usage":{"input_tokens":9,"output_tokens":3,"input_tokens_details":{"cached_tokens":2},"output_tokens_details":{"reasoning_tokens":1}}}}\n\ndata: [DONE]\n\n';
  const { relay, records } = await fixture(t, (req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(payload.slice(0, 40));
    setImmediate(() => res.end(payload.slice(40)));
  });
  const result = await call(relay, '/v1/responses', { method: 'POST', body: '{"model":"m","stream":true}' });
  assert.equal(result.body, payload);
  assert.deepEqual([records[0].extId, records[0].input, records[0].cached, records[0].output, records[0].reasoning], ['resp_42', 9, 2, 3, 1]);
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
  socket.write(`POST /v1/responses HTTP/1.1\r\nHost: 127.0.0.1:${relay.address().port}\r\nAuthorization: Bearer ${KEY}\r\n` +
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
  assert.deepEqual(asked, ['Other app']);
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
  assert.deepEqual([records[0].extId, records[0].model, records[0].input, records[0].output], ['resp_1', 'gpt-real', 11, 800000]);
});

test('refuses missing credentials and 1.0.3 uh_ tokens with JSON in each provider shape', async (t) => {
  const { relay, records, seen } = await fixture(t, (_req, res) => res.end('{}'));
  const missing = await call(relay, '/v1/responses', { method: 'POST', body: '{}', headers: { authorization: '' } });
  assert.equal(missing.status, 401);
  assert.equal(JSON.parse(missing.body).error.code, 'usage_harbor_no_key');
  assert.match(JSON.parse(missing.body).error.message, /OPENAI_API_KEY/);
  const anthropicMissing = await call(relay, '/anthropic/v1/messages', { method: 'POST', body: '{}', headers: { authorization: '' } });
  assert.equal(anthropicMissing.status, 401);
  assert.equal(JSON.parse(anthropicMissing.body).type, 'error');
  assert.equal(JSON.parse(anthropicMissing.body).error.type, 'authentication_error');
  assert.match(JSON.parse(anthropicMissing.body).error.message, /ANTHROPIC_API_KEY/);
  const token = await call(relay, '/v1/models', { headers: { authorization: 'Bearer uh_' + 'a'.repeat(43) } });
  assert.equal(token.status, 401);
  assert.equal(JSON.parse(token.body).error.code, 'usage_harbor_token');
  assert.match(JSON.parse(token.body).error.message, /own OpenAI API key/);
  const anthropicToken = await call(relay, '/anthropic/v1/messages', { method: 'POST', body: '{}', headers: { authorization: '', 'x-api-key': 'uh_' + 'b'.repeat(43) } });
  assert.equal(anthropicToken.status, 401);
  assert.match(JSON.parse(anthropicToken.body).error.message, /own Anthropic API key/);
  assert.equal(seen.length, 0);
  assert.equal(records.length, 0);
});

test('routes Anthropic calls with the caller credentials and version headers unchanged', async (t) => {
  let upstream;
  const { relay, records, seen } = await fixture(t, {
    'api.openai.com': (_req, res) => { res.writeHead(500).end(); },
    'api.anthropic.com': (req, res) => {
      upstream = { url: req.url, headers: req.headers };
      req.resume();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'msg_01AbC', type: 'message', role: 'assistant', model: 'claude-sonnet-4-5-20250929',
        content: [{ type: 'tool_use', id: 'toolu_1', name: 'x', input: {} }],
        usage: { input_tokens: 10, cache_creation_input_tokens: 300, cache_read_input_tokens: 2000,
          cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 200 }, output_tokens: 50,
          speed: 'fast', inference_geo: 'us', service_tier: 'standard' } }));
    },
  });
  const result = await call(relay, '/anthropic/v1/messages?beta=true', { method: 'POST', body: '{"model":"claude-sonnet-4-5","max_tokens":5}',
    headers: { authorization: '', 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01',
      'anthropic-beta': 'interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14', 'accept-encoding': 'gzip',
      'user-agent': 'claude-cli/2.0.50 (external, cli)', 'x-claude-code-session-id': 'a1b2c3d4-e5f6', 'content-type': 'application/json' } });
  assert.equal(result.status, 200);
  assert.equal(seen[0].hostname, 'api.anthropic.com');
  assert.equal(seen[0].headers.host, 'api.anthropic.com');
  assert.equal(upstream.url, '/v1/messages?beta=true');
  assert.equal(upstream.headers['x-api-key'], ANTHROPIC_KEY);
  assert.equal(upstream.headers.authorization, '');
  assert.equal(upstream.headers['anthropic-version'], '2023-06-01');
  assert.equal(upstream.headers['anthropic-beta'], 'interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14');
  assert.equal(upstream.headers['accept-encoding'], 'identity');
  assert.equal(upstream.headers['x-claude-code-session-id'], 'a1b2c3d4-e5f6');
  assert.deepEqual({ ...records[0], at: 'time', milliseconds: 0 }, {
    source: 'relay', extId: 'msg_01AbC', at: 'time', provider: 'anthropic', model: 'claude-sonnet-4-5-20250929', client: 'Claude Code',
    project: null, branch: null, session: 'a1b2c3d4-e5f6', endpoint: '/anthropic/v1/messages', status: 200, milliseconds: 0,
    input: 2310, cached: 2000, cacheWrite: 300, cacheWrite1h: 200, output: 50, reasoning: null, speed: 'fast', geo: 'us',
    keyHint: '\u20269876', knownCost: null });
});

test('takes the last cumulative Anthropic stream usage and never adds deltas', async (t) => {
  const events = [
    ['message_start', { type: 'message_start', message: { id: 'msg_stream1', type: 'message', model: 'claude-opus-4-5', content: [],
      usage: { input_tokens: 12, cache_creation_input_tokens: 40, cache_read_input_tokens: 900, cache_creation: { ephemeral_5m_input_tokens: 40, ephemeral_1h_input_tokens: 0 }, output_tokens: 1 } } }],
    ['ping', { type: 'ping' }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '"usage": {"output_tokens": 999}' } }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: null }, usage: { output_tokens: 30 } }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 12, cache_creation_input_tokens: 40, cache_read_input_tokens: 900, output_tokens: 55 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  const payload = events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');
  const { relay, records } = await fixture(t, (req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    for (let i = 0; i < payload.length; i += 37) res.write(payload.slice(i, i + 37));
    res.end();
  });
  const result = await call(relay, '/anthropic/v1/messages', { method: 'POST', body: '{"stream":true}', headers: { authorization: '', 'x-api-key': 'sk-ant-k1' } });
  assert.equal(result.body, payload);
  assert.deepEqual([records[0].extId, records[0].model, records[0].input, records[0].cached, records[0].cacheWrite, records[0].cacheWrite1h, records[0].output],
    ['msg_stream1', 'claude-opus-4-5', 952, 900, 40, 0, 55]);
});

test('labels clients from x-usage-harbor-client or the User-Agent and never forwards our headers', async (t) => {
  const forwarded = [];
  const { relay, records } = await fixture(t, (req, res) => { forwarded.push(req.headers); req.resume(); res.end('{}'); });
  const cases = [
    [{ 'x-usage-harbor-client': '  Nightly report  ', 'user-agent': 'codex_cli_rs/0.63.0' }, 'Nightly report'],
    [{ 'x-usage-harbor-client': 'x'.repeat(49), 'user-agent': 'codex_cli_rs/0.63.0 (Mac OS 15.1; arm64)' }, 'Codex'],
    [{ 'x-usage-harbor-client': 'bad\tname', 'user-agent': 'opencode/1.0.10 ai-sdk/5' }, 'OpenCode'],
    [{ 'user-agent': 'OpenAI/JS 6.9.0' }, 'Node (OpenAI SDK)'],
    [{ 'user-agent': 'Anthropic/Python 0.75.0' }, 'Python (Anthropic SDK)'],
    [{ 'user-agent': 'Anthropic/JS 0.70.0' }, 'Node (Anthropic SDK)'],
    [{ 'user-agent': 'litellm/1.80.0' }, 'LiteLLM'],
    [{ 'user-agent': 'curl/8.7.1' }, 'Other app'],
    [{}, 'Other app'],
  ];
  for (const [headers] of cases) await call(relay, '/v1/models', { headers: { ...headers, 'x-usage-harbor-extra': '1' } });
  assert.deepEqual(records.map((record) => record.client), cases.map(([, label]) => label));
  assert.ok(forwarded.every((headers) => !Object.keys(headers).some((name) => name.startsWith('x-usage-harbor-'))));
});

test('refuses Anthropic calls over budget in the Anthropic error shape', async (t) => {
  const { relay, records, seen } = await fixture(t, (_req, res) => res.end('{}'), () => 'Daily cap reached.');
  const refused = await call(relay, '/anthropic/v1/messages', { method: 'POST', body: '{}', headers: { authorization: '', 'x-api-key': 'sk-ant-k1' } });
  assert.equal(refused.status, 429);
  assert.equal(refused.headers['x-should-retry'], 'false');
  assert.deepEqual(JSON.parse(refused.body), { type: 'error', error: { type: 'rate_limit_error', message: 'Daily cap reached.' } });
  // Token counting is not a billable call.
  assert.equal((await call(relay, '/anthropic/v1/messages/count_tokens', { method: 'POST', body: '{}', headers: { authorization: '', 'x-api-key': 'sk-ant-k1' } })).status, 200);
  assert.equal(seen.length, 1);
  assert.deepEqual(records.map((record) => [record.endpoint, record.status, record.provider]), [['/anthropic/v1/messages', 429, 'anthropic'], ['/anthropic/v1/messages/count_tokens', 200, 'anthropic']]);
});

test('refuses a key on the other provider route and never forwards the other provider headers', async (t) => {
  let upstream = [];
  const { relay, records, seen } = await fixture(t, (req, res) => { upstream.push(req.headers); req.resume(); res.end('{}'); });
  const port = relay.address().port;
  for (const headers of [{ authorization: '', 'x-api-key': ANTHROPIC_KEY }, { authorization: `Bearer ${ANTHROPIC_KEY}` }]) {
    const wrong = await call(relay, '/v1/responses', { method: 'POST', body: '{}', headers });
    assert.equal(wrong.status, 401);
    assert.equal(JSON.parse(wrong.body).error.message.includes(`ANTHROPIC_BASE_URL to http://127.0.0.1:${port}/anthropic`), true);
  }
  const openaiOnAnthropic = await call(relay, '/anthropic/v1/messages', { method: 'POST', body: '{}' });
  assert.equal(openaiOnAnthropic.status, 401);
  assert.match(JSON.parse(openaiOnAnthropic.body).error.message, new RegExp(`127\\.0\\.0\\.1:${port}/v1 `));
  assert.equal(seen.length, 0);
  assert.equal(records.length, 0);
  // Claude OAuth tokens are Bearer sk-ant- tokens and still pass on the Anthropic route.
  assert.equal((await call(relay, '/anthropic/v1/models', { headers: { authorization: `Bearer ${ANTHROPIC_KEY}`, 'openai-organization': 'org-x', 'anthropic-version': '2023-06-01' } })).status, 200);
  assert.equal((await call(relay, '/v1/models', { headers: { 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01', 'openai-organization': 'org-x' } })).status, 200);
  assert.equal(upstream[0]['openai-organization'], undefined);
  assert.equal(upstream[0]['anthropic-version'], '2023-06-01');
  assert.equal(upstream[1]['x-api-key'], undefined);
  assert.equal(upstream[1]['anthropic-version'], undefined);
  assert.equal(upstream[1]['openai-organization'], 'org-x');
  assert.equal(upstream[1].authorization, `Bearer ${KEY}`);
});

test('the uh_ refusal says how to keep a 1.0.3 daily limit', async (t) => {
  const { relay } = await fixture(t, (_req, res) => res.end('{}'));
  const token = await call(relay, '/v1/models', { headers: { authorization: 'Bearer uh_' + 'a'.repeat(43) } });
  assert.match(JSON.parse(token.body).error.message, /To keep a daily limit set in 1\.0\.3, send the header x-usage-harbor-client with the old client name\./);
});

test('reads an oversized Anthropic message id even when model comes before id', () => {
  const head = '{"model":"claude-sonnet-4-5","id":"msg_01Head","type":"message","content":[{"type":"tool_use","id":"toolu_1"';
  const record = { provider: 'anthropic', model: null, extId: null };
  readUsageFromTail('..."usage":{"input_tokens":5,"output_tokens":7}}', record, head);
  assert.deepEqual([record.extId, record.model, record.output], ['msg_01Head', 'claude-sonnet-4-5', 7]);
});

test('OpenAI cache write tokens are read and billed at the cache write price', () => {
  // The usage shape in https://developers.openai.com/api/docs/guides/prompt-caching, where input_tokens holds reads and writes.
  const record = { provider: 'openai', model: null, input: null, cached: null, cacheWrite: null, output: null, reasoning: null };
  readUsageFromTail(JSON.stringify({ id: 'resp_abc123', model: 'gpt-6.2-sol', usage: { input_tokens: 15000, output_tokens: 10,
    input_tokens_details: { cached_tokens: 12000, cache_write_tokens: 3000 } } }), record);
  assert.deepEqual([record.input, record.cached, record.cacheWrite, record.output], [15000, 12000, 3000, 10]);
  // GPT-6.2 Sol: (12000 * $0.10 + 3000 * $2.50 + 10 * $10) / 1M
  assert.equal(createPricer()(record).cost, 0.0088);
});
