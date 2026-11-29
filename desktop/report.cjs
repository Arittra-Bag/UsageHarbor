'use strict';

const DAY = 86400;
const MAX_PAGES = 50;
const MAX_BODY = 2 * 1024 * 1024;
const TIMEOUT_MS = 15000;

function number(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error('OpenAI returned an invalid report.');
  }
  return value;
}

async function readBody(response) {
  const length = response.headers?.get('content-length');
  if (length && Number(length) > MAX_BODY) throw new Error('OpenAI report is too large.');
  if (!response.body || typeof response.body.getReader !== 'function') {
    throw new Error('OpenAI returned an invalid report.');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel().catch(() => {});
        throw new Error('OpenAI report is too large.');
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString('utf8'));
  } catch {
    throw new Error('OpenAI returned an invalid report.');
  }
}

async function pages(path, params, key, fetchImpl) {
  const seen = new Set();
  const buckets = [];
  let cursor;
  for (let i = 0; i < MAX_PAGES; i++) {
    const url = new URL(path, 'https://api.openai.com');
    for (const [name, value] of params) url.searchParams.append(name, value);
    if (cursor) url.searchParams.set('page', cursor);
    const controller = new AbortController();
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('OpenAI report request timed out.'));
        }, TIMEOUT_MS);
      });
      const request = (async () => {
        const response = await fetchImpl(url.toString(), {
          headers: { Authorization: `Bearer ${key}` },
          redirect: 'error',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('OpenAI report request failed.');
        return readBody(response);
      })();
      const data = await Promise.race([request, timeout]);
      if (!data || !Array.isArray(data.data) || typeof data.has_more !== 'boolean') {
        throw new Error('OpenAI returned an invalid report.');
      }
      buckets.push(...data.data);
      if (!data.has_more) return buckets;
      if (typeof data.next_page !== 'string' || !data.next_page || data.next_page.length > 1024 || seen.has(data.next_page)) {
        throw new Error('OpenAI returned invalid pagination.');
      }
      seen.add(data.next_page);
      cursor = data.next_page;
    } catch (error) {
      if (error.message === 'OpenAI report request timed out.') throw error;
      throw new Error('Unable to read the OpenAI report. Check your admin key and connection.');
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  throw new Error('OpenAI report exceeded the page limit.');
}

async function readOpenAIReport({ key, project, fetchImpl = fetch, now = new Date() }) {
  if (typeof key !== 'string' || !key.trim() || /[\r\n]/.test(key)) throw new Error('An admin key is required.');
  if (project != null && project !== '' && (typeof project !== 'string' || !/^proj_[a-zA-Z0-9_-]{1,128}$/.test(project))) {
    throw new Error('Invalid project ID.');
  }
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()) || typeof fetchImpl !== 'function') {
    throw new Error('Invalid report options.');
  }
  const end = Math.floor(now.getTime() / 1000);
  const start = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 1000) - 6 * DAY;
  const params = [['start_time', String(start)], ['end_time', String(end)], ['bucket_width', '1d'], ['limit', '7']];
  if (project) params.push(['project_ids[]', project]);
  // Daily Costs only returns today's bucket when the end is the next UTC boundary.
  const costParams = params.map(([name, value]) => [name, name === 'end_time' ? String(start + 7 * DAY) : value]);
  const [costBuckets, usageBuckets] = await Promise.all([
    pages('/v1/organization/costs', costParams, key, fetchImpl),
    pages('/v1/organization/usage/completions', params, key, fetchImpl),
  ]);
  const costs = Array.from({ length: 7 }, (_, i) => ({ day: new Date((start + i * DAY) * 1000).toISOString().slice(0, 10), micros: 0 }));
  const usage = { requests: 0, input: 0, cached: 0, output: 0 };
  const costDays = new Set();
  for (const bucket of costBuckets) {
    if (!bucket || !Number.isInteger(bucket.start_time) || !Array.isArray(bucket.results)) throw new Error('OpenAI returned an invalid report.');
    const index = Math.floor((bucket.start_time - start) / DAY);
    if (index < 0 || index >= 7 || bucket.start_time >= end || bucket.start_time !== start + index * DAY || costDays.has(index)) throw new Error('OpenAI returned an invalid report.');
    costDays.add(index);
    for (const result of bucket.results) {
      if (!result?.amount || String(result.amount.currency).toLowerCase() !== 'usd') throw new Error('OpenAI returned an unsupported currency.');
      const value = result.amount.value;
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('OpenAI returned an invalid cost.');
      costs[index].micros += Math.sign(value) * Math.round(Math.abs(value) * 1000000);
      if (!Number.isSafeInteger(costs[index].micros)) throw new Error('OpenAI returned an invalid report.');
    }
  }
  const usageDays = new Set();
  for (const bucket of usageBuckets) {
    if (!bucket || !Number.isInteger(bucket.start_time) || bucket.start_time < start || bucket.start_time >= end || (bucket.start_time - start) % DAY !== 0 || usageDays.has(bucket.start_time) || !Array.isArray(bucket.results)) throw new Error('OpenAI returned an invalid report.');
    usageDays.add(bucket.start_time);
    for (const result of bucket.results) {
      for (const [target, field] of [['requests', 'num_model_requests'], ['input', 'input_tokens'], ['cached', 'input_cached_tokens'], ['output', 'output_tokens']]) {
        usage[target] += number(result?.[field]);
        if (!Number.isSafeInteger(usage[target])) throw new Error('OpenAI returned an invalid report.');
      }
    }
  }
  return { checkedAt: now.toISOString(), start: new Date(start * 1000).toISOString(), end: new Date(end * 1000).toISOString(), costs, usage, currency: 'USD' };
}

module.exports = { readOpenAIReport };
