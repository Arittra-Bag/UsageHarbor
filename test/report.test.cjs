'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readOpenAIReport } = require('../desktop/report.cjs');

const now = new Date('2026-11-29T12:34:56Z');
const start = Date.parse('2026-11-23T00:00:00Z') / 1000;
const page = (data, has_more = false, next_page = null) => new Response(JSON.stringify({ data, has_more, next_page }));
const cost = (day, value) => ({ start_time: start + day * 86400, results: [{ amount: { value, currency: 'usd' } }] });
const usage = (day) => ({ start_time: start + day * 86400, results: [{ num_model_requests: 3, input_tokens: 10, input_cached_tokens: 4, output_tokens: 2 }] });

test('fetches only the official endpoints, filters both, and aggregates pages', async () => {
  const calls = [];
  const result = await readOpenAIReport({ key: 'secret', project: 'proj_abc-123', now, fetchImpl: async (url, options) => {
    calls.push({ url: new URL(url), options });
    if (url.includes('/costs')) return url.includes('page=next') ? page([cost(1, 0.25), cost(6, -0.05)]) : page([cost(0, 0.1)], true, 'next');
    return page([usage(0), usage(1)]);
  } });
  assert.equal(calls.length, 3);
  for (const { url, options } of calls) {
    assert.equal(url.origin, 'https://api.openai.com');
    assert.ok(['/v1/organization/costs', '/v1/organization/usage/completions'].includes(url.pathname));
    assert.equal(url.searchParams.get('project_ids[]'), 'proj_abc-123');
    assert.equal(url.searchParams.get('start_time'), String(start));
    const end = url.pathname.endsWith('/costs') ? start + 7 * 86400 : now.getTime() / 1000;
    assert.equal(url.searchParams.get('end_time'), String(end));
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer secret');
  }
  assert.equal(result.checkedAt, now.toISOString());
  assert.equal(result.start, '2026-11-23T00:00:00.000Z');
  assert.equal(result.end, now.toISOString());
  assert.deepEqual(result.costs.map(item => item.micros), [100000, 250000, 0, 0, 0, 0, -50000]);
  assert.equal(result.costs[6].day, '2026-11-29');
  assert.deepEqual(result.usage, { requests: 6, input: 20, cached: 8, output: 4 });
  assert.equal(result.currency, 'USD');
});

test('rejects invalid project without making requests', async () => {
  await assert.rejects(readOpenAIReport({ key: 'secret', project: 'proj_x&other=y', now, fetchImpl: () => assert.fail('fetch called') }), /project/);
});

test('rejects repeated pagination and suppresses response and network errors', async () => {
  await assert.rejects(readOpenAIReport({ key: 'secret', now, fetchImpl: async url => url.includes('/costs') ? page([], true, 'repeat') : page([]) }), /Unable to read/);
  await assert.rejects(readOpenAIReport({ key: 'secret', now, fetchImpl: async () => { throw new Error('secret response'); } }), error => !error.message.includes('secret'));
  await assert.rejects(readOpenAIReport({ key: 'secret', now, fetchImpl: async () => new Response('secret response', { status: 401 }) }), error => !error.message.includes('secret'));
});

test('rejects malformed reports and non-USD amounts', async () => {
  await assert.rejects(readOpenAIReport({ key: 'secret', now, fetchImpl: async url => url.includes('/costs') ? page([{ start_time: start, results: [{ amount: { value: 1, currency: 'eur' } }] }]) : page([]) }), /currency/);
  await assert.rejects(readOpenAIReport({ key: 'secret', now, fetchImpl: async () => new Response('{') }), /Unable to read/);
});
