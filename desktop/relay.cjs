'use strict';

const http = require('node:http');
const https = require('node:https');
const { TextDecoder } = require('node:util');

// Usage is read only from these calls. Other /v1 calls pass through unmetered so a retrieved response is never counted twice.
const METERED = new Map([
  ['/v1/responses', 'POST'],
  ['/v1/chat/completions', 'POST'],
  ['/v1/embeddings', 'POST'],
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

function readUsage(data, record) {
  if (!data || typeof data !== 'object') return;
  const response = data.response && typeof data.response === 'object' ? data.response : data;
  if (typeof response.model === 'string' && /^[A-Za-z0-9][A-Za-z0-9_:.-]{0,127}$/.test(response.model)) {
    record.model = response.model;
  }
  const usage = response.usage;
  if (!usage || typeof usage !== 'object') return;
  record.input = numberOrNull(usage.input_tokens ?? usage.prompt_tokens);
  record.output = numberOrNull(usage.output_tokens ?? usage.completion_tokens);
  record.cached = numberOrNull(usage.input_tokens_details?.cached_tokens ?? usage.prompt_tokens_details?.cached_tokens);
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

function readUsageFromTail(text, record, head = '') {
  const usage = [...text.matchAll(/"usage"\s*:\s*\{/g)].at(-1);
  if (usage) {
    const start = usage.index + usage[0].length - 1;
    const end = objectEnd(text, start);
    try { if (end > 0) readUsage({ usage: JSON.parse(text.slice(start, end)) }, record); } catch { /* Damaged tail leaves usage unknown. */ }
  }
  if (record.model === null) {
    // Responses and Chat Completions name the model near the start, embeddings just before usage.
    // Metadata, which can hold a "model" string, comes after usage, so later matches are ignored.
    const first = [...head.matchAll(MODEL_FIELD)][0];
    const beforeUsage = usage ? [...text.slice(0, usage.index).matchAll(MODEL_FIELD)].at(-1) : undefined;
    const model = first?.[1] ?? beforeUsage?.[1];
    if (model) readUsage({ model }, record);
  }
}

function usageObserver(contentType, record) {
  const decoder = new TextDecoder();
  const sse = /^text\/event-stream\b/i.test(contentType || '');
  let buffer = '';
  let head = '';
  let truncated = false;
  function parseEvent(event) {
    const lines = event.split(/\r?\n/).filter((line) => line.startsWith('data:'));
    const data = lines.map((line) => line.slice(5).replace(/^ /, '')).join('\n');
    if (!data || data === '[DONE]') return;
    try { readUsage(JSON.parse(data), record); } catch { /* Ignore non-JSON events. */ }
  }
  function handleEvent(event) {
    if (truncated) readUsageFromTail(event.slice(-TAIL), record, head);
    else if (event.length > MAX_EVENT) readUsageFromTail(event.slice(-TAIL), record, event.slice(0, TAIL));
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
      else if (truncated) readUsageFromTail(buffer + tail, record, head);
      else {
        buffer += tail;
        try { readUsage(JSON.parse(buffer), record); } catch { /* Missing or non-JSON usage remains unknown. */ }
      }
    },
  };
}

// allow(client) returns null to forward a billable call, or a message to refuse it with 429.
function startRelay({ getKey, getClientToken, onRecord, allow = () => null, port = 8766, request = https.request }) {
  if (typeof getKey !== 'function' || typeof getClientToken !== 'function' || typeof onRecord !== 'function') {
    throw new TypeError('getKey, getClientToken and onRecord are required');
  }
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
    // Organization endpoints need an Admin key, which the relay never holds.
    if (!API_PATH.test(path) || path === '/v1/organization' || path.startsWith('/v1/organization/')) { res.writeHead(404).end(); return; }
    if (!METHODS.has(req.method)) { res.writeHead(405, { Allow: 'GET, POST, DELETE' }).end(); return; }
    const metered = METERED.get(path) === req.method;
    const match = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization || '');
    let client;
    try { client = match && getClientToken(match[1], path); } catch { client = null; }
    if (typeof client !== 'string' || !client) { res.writeHead(401).end(); return; }
    let key;
    try { key = getKey(); } catch { key = null; }
    if (typeof key !== 'string' || !key || /[\r\n]/.test(key)) { res.writeHead(503).end(); return; }
    const started = Date.now();
    const record = { at: new Date().toISOString(), client, endpoint: path, model: null, status: null, milliseconds: null, input: null, cached: null, output: null, reasoning: null };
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
      const body = JSON.stringify({ error: { message: String(refusal), type: 'insufficient_quota', param: null, code: 'usage_harbor_budget' } });
      // x-should-retry stops the OpenAI SDKs from retrying a refusal that will not change for a while.
      res.writeHead(429, { 'content-type': 'application/json', 'x-should-retry': 'false', connection: 'close' }).end(body);
      finish(429);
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
      const headers = {};
      for (const name of ['content-type', 'accept', 'openai-beta']) {
        if (req.headers[name] !== undefined) headers[name] = req.headers[name];
      }
      headers.authorization = `Bearer ${key}`;
      headers.host = 'api.openai.com';
      headers['content-length'] = String(body.length);
      try {
        upstream = request({ protocol: 'https:', hostname: 'api.openai.com', port: 443, path: path + query, method: req.method, headers }, (upstreamRes) => {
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
