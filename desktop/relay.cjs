'use strict';

const http = require('node:http');
const https = require('node:https');
const { TextDecoder } = require('node:util');

// Usage is read only from these calls. Other calls pass through unmetered so a retrieved response is never counted twice.
const METERED = new Map([
  ['/v1/responses', 'POST'],
  ['/v1/chat/completions', 'POST'],
  ['/v1/embeddings', 'POST'],
  ['/anthropic/v1/messages', 'POST'],
]);
const METHODS = new Set(['GET', 'POST', 'DELETE']);
// Plain /v1 segments only: no percent-encoding, empty, dot or dot-dot segments. Colons allow fine-tuned model IDs.
const API_PATH = /^\/v1(?:\/[A-Za-z0-9_~-][A-Za-z0-9._~:-]*)+$/;
const MAX_REQUEST = 10 * 1024 * 1024;
// After a 413 the relay keeps discarding upload bytes up to this total so the client can read the answer.
const MAX_DRAIN = 2 * MAX_REQUEST;
const MAX_RESPONSE = 2 * 1024 * 1024;
const MAX_EVENT = 256 * 1024;
// Oversized bodies keep only this much of their end, which is where OpenAI puts usage.
const TAIL = 64 * 1024;
// Matches the OpenAI SDK default. Non-streaming reasoning calls send nothing until they finish.
const UPSTREAM_IDLE_MS = 600000;
const HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
// Never forwarded upstream: the relay sets host and length itself, and browser state or our own headers must not leak.
const DROPPED = new Set(['host', 'content-length', 'origin', 'cookie', 'expect', 'accept-encoding']);
const CLIENTS = [
  ['codex_cli_rs/', 'Codex'], ['claude-cli/', 'Claude Code'], ['opencode/', 'OpenCode'],
  ['OpenAI/Python', 'Python (OpenAI SDK)'], ['OpenAI/JS', 'Node (OpenAI SDK)'],
  ['Anthropic/Python', 'Python (Anthropic SDK)'], ['Anthropic/JS', 'Node (Anthropic SDK)'], ['litellm/', 'LiteLLM'],
];

function clientLabel(headers) {
  const named = String(headers['x-usage-harbor-client'] ?? '').trim();
  if (/^[\x20-\x7e]{1,48}$/.test(named)) return named;
  const agent = String(headers['user-agent'] ?? '');
  return CLIENTS.find(([prefix]) => agent.includes(prefix))?.[1] ?? 'Other app';
}

function errorBody(provider, status, code, message) {
  if (provider === 'anthropic') {
    return JSON.stringify({ type: 'error', error: { type: status === 429 ? 'rate_limit_error' : 'authentication_error', message } });
  }
  return JSON.stringify({ error: { message, type: status === 429 ? 'insufficient_quota' : 'invalid_request_error', param: null, code } });
}

function headersWithoutHop(headers) {
  const result = {};
  const connection = String(headers.connection || '').toLowerCase().split(',').map((s) => s.trim());
  for (const [name, value] of Object.entries(headers)) {
    if (!HOP_HEADERS.has(name.toLowerCase()) && !connection.includes(name.toLowerCase()) && value !== undefined) result[name] = value;
  }
  return result;
}

function numberOrNull(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readModel(source, record) {
  if (typeof source.model === 'string' && /^[A-Za-z0-9][A-Za-z0-9_:.-]{0,127}$/.test(source.model)) record.model = source.model;
}

// Anthropic streams repeat cumulative usage in message_delta, so each field keeps its last value and is never added.
function readAnthropicUsage(data, record, raw) {
  const message = data.type === 'message_start' && data.message && typeof data.message === 'object' ? data.message : data;
  readModel(message, record);
  if (typeof message.id === 'string' && /^msg_[A-Za-z0-9_-]{1,120}$/.test(message.id)) record.extId = message.id;
  const usage = message.usage ?? data.usage;
  if (!usage || typeof usage !== 'object') return;
  for (const [name, value] of Object.entries(usage)) if (value !== null && value !== undefined) raw[name] = value;
  const input = numberOrNull(raw.input_tokens);
  const read = numberOrNull(raw.cache_read_input_tokens) ?? 0;
  const write = numberOrNull(raw.cache_creation_input_tokens) ?? 0;
  record.input = input === null ? null : input + read + write;
  record.cached = input === null ? null : read;
  record.cacheWrite = input === null ? null : write;
  record.cacheWrite1h = input === null ? null : numberOrNull(raw.cache_creation?.ephemeral_1h_input_tokens) ?? 0;
  record.output = numberOrNull(raw.output_tokens);
  record.reasoning = numberOrNull(raw.output_tokens_details?.thinking_tokens);
  record.speed = raw.speed === 'fast' ? 'fast' : null;
  record.geo = raw.inference_geo === 'us' ? 'us' : null;
}

function readUsage(data, record, raw = {}) {
  if (!data || typeof data !== 'object') return;
  if (record.provider === 'anthropic') { readAnthropicUsage(data, record, raw); return; }
  const response = data.response && typeof data.response === 'object' ? data.response : data;
  readModel(response, record);
  if (typeof response.id === 'string' && /^(?:resp_|chatcmpl-)[A-Za-z0-9_-]{1,120}$/.test(response.id)) record.extId = response.id;
  const usage = response.usage;
  if (!usage || typeof usage !== 'object') return;
  record.input = numberOrNull(usage.input_tokens ?? usage.prompt_tokens);
  record.output = numberOrNull(usage.output_tokens ?? usage.completion_tokens);
  record.cached = numberOrNull(usage.input_tokens_details?.cached_tokens ?? usage.prompt_tokens_details?.cached_tokens);
  // GPT-5.6 and later count cache writes inside input_tokens and bill them at the cache write price.
  record.cacheWrite = numberOrNull(usage.input_tokens_details?.cache_write_tokens);
  record.reasoning = numberOrNull(usage.output_tokens_details?.reasoning_tokens ?? usage.completion_tokens_details?.reasoning_tokens);
}

// usage follows output, data and tools in OpenAI responses, so the last usage object in a tail is the real one.
// Only a "usage" key with an object value counts: response metadata holds strings, so "tag":"usage" cannot match,
// and a quoted "usage" inside a JSON string is escaped.
const MODEL_FIELD = /"model"\s*:\s*"([^"\\]{1,128})"/g;
// Index just past the JSON object that opens at start, or -1 if the text ends first.
function objectEnd(text, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escaped) escaped = false;
    else if (inString && ch === '\\') escaped = true;
    else if (ch === '"') inString = !inString;
    else if (!inString && ch === '{') depth++;
    else if (!inString && ch === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

function readUsageFromTail(text, record, head = '', raw = {}) {
  const usage = [...text.matchAll(/"usage"\s*:\s*\{/g)].at(-1);
  if (usage) {
    const start = usage.index + usage[0].length - 1;
    const end = objectEnd(text, start);
    try { if (end > 0) readUsage({ usage: JSON.parse(text.slice(start, end)) }, record, raw); } catch { /* Damaged tail leaves usage unknown. */ }
  }
  // The response id opens the body, before any content that could hold other ids. Anthropic may put "model" first,
  // so its message id is the first msg_ id in the head.
  const id = record.provider === 'anthropic' ? /"id"\s*:\s*"(msg_[^"\\]{1,124})"/.exec(head)?.[1]
    : /^\s*\{\s*"id"\s*:\s*"([^"\\]{1,128})"/.exec(head)?.[1];
  if (id && record.extId == null) readUsage({ id }, record, {});
  if (record.model === null) {
    // Responses and Chat Completions name the model near the start, embeddings just before usage.
    // Metadata, which can hold a "model" string, comes after usage, so later matches are ignored.
    const first = [...head.matchAll(MODEL_FIELD)][0];
    const beforeUsage = usage ? [...text.slice(0, usage.index).matchAll(MODEL_FIELD)].at(-1) : undefined;
    const model = first?.[1] ?? beforeUsage?.[1];
    if (model) readUsage({ model }, record, {});
  }
}

// The head of an oversized event starts with its event and data lines.
function eventData(head) {
  return head.replace(/^(?:[^\n]*\n)*?data: ?/, '');
}

function usageObserver(contentType, record) {
  const decoder = new TextDecoder();
  const raw = {};
  const sse = /^text\/event-stream\b/i.test(contentType || '');
  let buffer = '';
  let head = '';
  let truncated = false;
  function parseEvent(event) {
    const lines = event.split(/\r?\n/).filter((line) => line.startsWith('data:'));
    const data = lines.map((line) => line.slice(5).replace(/^ /, '')).join('\n');
    if (!data || data === '[DONE]') return;
    try { readUsage(JSON.parse(data), record, raw); } catch { /* Ignore non-JSON events. */ }
  }
  function handleEvent(event) {
    if (truncated) readUsageFromTail(event.slice(-TAIL), record, eventData(head), raw);
    else if (event.length > MAX_EVENT) readUsageFromTail(event.slice(-TAIL), record, eventData(event.slice(0, TAIL)), raw);
    else parseEvent(event);
    truncated = false;
    head = '';
  }
  function feedSse(text, final = false) {
    buffer += text;
    let match;
    while ((match = /\r?\n\r?\n/.exec(buffer))) {
      const event = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      handleEvent(event);
    }
    if (buffer.length > MAX_EVENT) {
      if (!truncated) head = buffer.slice(0, TAIL);
      buffer = buffer.slice(-TAIL);
      truncated = true;
    }
    if (final && buffer) handleEvent(buffer);
  }
  return {
    write(chunk) {
      const text = decoder.decode(chunk, { stream: true });
      if (sse) feedSse(text);
      else {
        buffer += text;
        if (buffer.length > (truncated ? 2 * TAIL : MAX_RESPONSE)) {
          if (!truncated) head = buffer.slice(0, TAIL);
          buffer = buffer.slice(-TAIL);
          truncated = true;
        }
      }
    },
    end() {
      const tail = decoder.decode();
      if (sse) feedSse(tail, true);
      else if (truncated) readUsageFromTail(buffer + tail, record, head, raw);
      else {
        buffer += tail;
        try { readUsage(JSON.parse(buffer), record, raw); } catch { /* Missing or non-JSON usage remains unknown. */ }
      }
    },
  };
}

// allow(client) returns null to forward a billable call, or a message to refuse it with 429.
// request(options, callback) is https.request, or a stand-in that routes each upstream host in tests.
function startRelay({ onRecord, allow = () => null, port = 8766, request = https.request }) {
  if (typeof onRecord !== 'function') throw new TypeError('onRecord is required');
  const server = http.createServer((req, res) => {
    const address = server.address();
    const host = req.headers.host || '';
    if (!address || !new RegExp(`^(?:localhost|127\\.0\\.0\\.1)(?::${address.port})?$`, 'i').test(host) || req.headers.origin !== undefined) {
      res.writeHead(403).end();
      return;
    }
    const queryAt = req.url.indexOf('?');
    const path = queryAt < 0 ? req.url : req.url.slice(0, queryAt);
    const query = queryAt < 0 ? '' : req.url.slice(queryAt);
    const provider = path.startsWith('/anthropic/') ? 'anthropic' : 'openai';
    const upstreamPath = provider === 'anthropic' ? path.slice('/anthropic'.length) : path;
    // Organization endpoints need an Admin key and have no place in a usage relay.
    if (!API_PATH.test(upstreamPath) || /^\/v1\/organizations?(?:\/|$)/.test(upstreamPath)) { res.writeHead(404).end(); return; }
    if (!METHODS.has(req.method)) { res.writeHead(405, { Allow: 'GET, POST, DELETE' }).end(); return; }
    const metered = METERED.get(path) === req.method;
    const bearer = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization || '')?.[1];
    const apiKey = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : '';
    // OpenAI never receives x-api-key, so the OpenAI route's key is the bearer token.
    const key = provider === 'openai' ? bearer : apiKey || bearer;
    function deny(code, message) {
      res.writeHead(401, { 'content-type': 'application/json' }).end(errorBody(provider, 401, code, message));
    }
    if (bearer?.startsWith('uh_') || apiKey.startsWith('uh_')) {
      deny('usage_harbor_token', 'Usage Harbor 1.0.4 no longer issues uh_ tokens. Give this tool its own '
        + (provider === 'anthropic' ? 'Anthropic' : 'OpenAI') + ' API key and keep the relay base URL. The relay forwards the key unchanged and never stores it.'
        + ' To keep a daily limit set in 1.0.3, send the header x-usage-harbor-client with the old client name.');
      return;
    }
    // A key sent to the other provider's route would reach the wrong company, so it never goes upstream.
    if (provider === 'openai' && ((apiKey && !bearer) || bearer?.startsWith('sk-ant-'))) {
      deny('usage_harbor_wrong_route', `This is an Anthropic key on the OpenAI route. Set ANTHROPIC_BASE_URL to http://127.0.0.1:${server.address().port}/anthropic in this tool.`);
      return;
    }
    if (provider === 'anthropic' && bearer?.startsWith('sk-') && !bearer.startsWith('sk-ant-')) {
      deny('usage_harbor_wrong_route', `This is an OpenAI key on the Anthropic route. Set OPENAI_BASE_URL to http://127.0.0.1:${server.address().port}/v1 in this tool.`);
      return;
    }
    if (!key) {
      deny('usage_harbor_no_key', provider === 'anthropic'
        ? 'No API key was sent. Set ANTHROPIC_API_KEY (sent as x-api-key) in this tool. Usage Harbor forwards it to Anthropic unchanged.'
        : 'No API key was sent. Set OPENAI_API_KEY (sent as Authorization: Bearer) in this tool. Usage Harbor forwards it to OpenAI unchanged.');
      return;
    }
    const client = clientLabel(req.headers);
    const session = /^[A-Za-z0-9_-]{1,128}$/.exec(req.headers['x-claude-code-session-id'] ?? '')?.[0] ?? null;
    const started = Date.now();
    const record = {
      source: 'relay', extId: null, at: new Date().toISOString(), provider, model: null, client, project: null, branch: null,
      session, endpoint: path, status: null, milliseconds: null, input: null, cached: null, cacheWrite: null, cacheWrite1h: null,
      output: null, reasoning: null, speed: null, geo: null, keyHint: '\u2026' + key.slice(-4), knownCost: null,
    };
    let recorded = false;
    let upstream;
    function finish(status) {
      if (recorded) return;
      recorded = true;
      record.status = status;
      record.milliseconds = Date.now() - started;
      try { onRecord({ ...record }); } catch (error) { server.emit('recordError', error); }
    }
    let refusal = null;
    // A failing budget check must not stop the user's tools, so it lets the call through and reports the error.
    try { refusal = metered ? allow(client) : null; } catch (error) { server.emit('recordError', error); }
    if (refusal) {
      // x-should-retry stops the OpenAI and Anthropic SDKs from retrying a refusal that will not change for a while.
      // Send the 429 payload at once, drain any remaining upload bytes, and end the response only once the request ends.
      const payload = errorBody(provider, 429, 'usage_harbor_budget', String(refusal));
      res.writeHead(429, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)), 'x-should-retry': 'false' });
      res.write(payload);
      finish(429);
      if (req.complete) res.end();
      else {
        req.on('end', () => { if (!res.writableEnded) res.end(); });
        req.on('error', () => { if (!res.writableEnded) res.end(); });
        req.resume();
      }
      return;
    }
    const chunks = [];
    let length = 0;
    req.on('data', (chunk) => {
      length += chunk.length;
      if (length > MAX_REQUEST) {
        // Send the 413 status at once but finish the response only when the upload ends. Node closes the socket
        // when a response finishes on a Connection: close request, and closing with unread upload bytes sends a
        // reset on Windows, so the client would see ECONNRESET instead of the 413 and the OpenAI SDKs would retry.
        if (!res.headersSent) {
          res.writeHead(413, { 'content-length': '0' });
          res.flushHeaders();
          finish(413);
        }
        if (length > MAX_DRAIN) { res.end(); req.socket.destroy(); }
      } else chunks.push(chunk);
    });
    req.on('aborted', () => { if (upstream) upstream.destroy(); finish(499); });
    req.on('error', () => { if (upstream) upstream.destroy(); finish(res.statusCode === 413 ? 413 : 400); });
    req.on('end', () => {
      if (length > MAX_REQUEST) { res.end(); return; }
      const body = Buffer.concat(chunks);
      if (metered) {
        try {
          const parsed = JSON.parse(body.toString('utf8'));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid body');
        } catch { res.writeHead(400).end(); finish(400); return; }
      }
      // The caller's own credentials and version headers pass through unchanged.
      const headers = {};
      for (const [name, value] of Object.entries(headersWithoutHop(req.headers))) {
        if (DROPPED.has(name) || name.startsWith('x-usage-harbor-')) continue;
        if (provider === 'openai' ? name === 'x-api-key' || name.startsWith('anthropic-') : name.startsWith('openai-')) continue;
        headers[name] = value;
      }
      const hostname = provider === 'anthropic' ? 'api.anthropic.com' : 'api.openai.com';
      headers.host = hostname;
      // Compressed answers would hide usage from the relay.
      headers['accept-encoding'] = 'identity';
      headers['content-length'] = String(body.length);
      try {
        upstream = request({ protocol: 'https:', hostname, port: 443, path: upstreamPath + query, method: req.method, headers }, (upstreamRes) => {
          const status = upstreamRes.statusCode || 502;
          const observer = metered && status < 300 ? usageObserver(upstreamRes.headers['content-type'], record) : null;
          res.writeHead(status, headersWithoutHop(upstreamRes.headers));
          upstreamRes.on('data', (chunk) => observer?.write(chunk));
          upstreamRes.on('end', () => { observer?.end(); finish(status); });
          upstreamRes.on('error', () => { finish(status); res.destroy(); });
          upstreamRes.on('aborted', () => { finish(status); res.destroy(); });
          upstreamRes.pipe(res);
        });
        upstream.setTimeout(UPSTREAM_IDLE_MS, () => {
          if (!res.headersSent) res.writeHead(504).end(); else res.destroy();
          finish(504);
          upstream.destroy();
        });
        upstream.on('error', () => {
          if (!res.headersSent) res.writeHead(502).end(); else res.destroy();
          finish(502);
        });
        res.on('close', () => {
          if (!res.writableFinished) { upstream.destroy(); finish(res.headersSent ? res.statusCode : 499); }
        });
        upstream.end(body);
      } catch {
        if (!res.headersSent) res.writeHead(502).end(); else res.destroy();
        finish(502);
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { server.removeListener('error', reject); resolve(server); });
  });
}

module.exports = { startRelay, readUsageFromTail };
