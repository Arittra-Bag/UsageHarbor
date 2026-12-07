'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { trimCatalog, loadCatalog, lookup, createPricer, refreshCatalog } = require('../desktop/pricing.cjs');

const M = 1e-6;
const FULL = {
  'fixture-claude': {
    litellm_provider: 'anthropic', mode: 'chat', input_cost_per_token: 4 * M, output_cost_per_token: 20 * M,
    cache_read_input_token_cost: 0.2 * M, cache_creation_input_token_cost: 5 * M, cache_creation_input_token_cost_above_1hr: 8 * M,
    cache_creation_input_token_cost_batches: 1 * M, provider_specific_entry: { us: 1.1, fast: 2 },
  },
  'fixture-small': {
    litellm_provider: 'anthropic', mode: 'chat', input_cost_per_token: 0.1 * M, output_cost_per_token: 0.5 * M,
    cache_read_input_token_cost: 0.01 * M, cache_creation_input_token_cost: 0.125 * M, cache_creation_input_token_cost_above_1hr: 0.2 * M,
    input_cost_per_token_above_100k_tokens: 0.5 * M, output_cost_per_token_above_100k_tokens: 2.5 * M,
    cache_read_input_token_cost_above_100k_tokens: 0.05 * M, cache_creation_input_token_cost_above_1hr_above_100k_tokens: 1 * M,
    input_cost_per_token_above_100k_tokens_batches: 9 * M,
  },
  'fixture-gpt': {
    litellm_provider: 'openai', mode: 'responses', input_cost_per_token: 2 * M, output_cost_per_token: 10 * M,
    cache_read_input_token_cost: 0.1 * M, input_cost_per_token_above_272k_tokens: 4 * M, output_cost_per_token_above_272k_tokens: 15 * M,
    cache_creation_input_token_cost_above_12hr: 5 * M, input_cost_per_token_priority: 8 * M,
  },
  'openai/fixture-gpt': { litellm_provider: 'openai', mode: 'chat', input_cost_per_token: 99 * M, output_cost_per_token: 99 * M },
  'anthropic/fixture-prefixed': { litellm_provider: 'anthropic', mode: 'chat', input_cost_per_token: 1 * M, output_cost_per_token: 2 * M },
  'fixture-image': { litellm_provider: 'openai', mode: 'image_generation', input_cost_per_token: 1 * M, output_cost_per_token: 1 * M },
  'fixture-other': { litellm_provider: 'cohere_chat', mode: 'chat', input_cost_per_token: 1 * M, output_cost_per_token: 1 * M },
};

function row(fields) {
  return { model: 'fixture-claude', input: 0, cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0, speed: null, geo: null, knownCost: null, ...fields };
}

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`);

test('trimCatalog keeps priced models of supported providers in USD per 1M with tiers', () => {
  const models = trimCatalog(FULL);
  assert.deepEqual(Object.keys(models), ['fixture-claude', 'fixture-gpt', 'fixture-prefixed', 'fixture-small']);
  assert.deepEqual(models['fixture-claude'], {
    provider: 'anthropic', mode: 'chat', input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8, us: 1.1, fast: 2,
  });
  assert.deepEqual(models['fixture-small'].tiers, [{ above: 100000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite1h: 1 }]);
  // The bare key wins over the prefixed copy, and 12 hour, priority and batch prices are dropped.
  assert.deepEqual(models['fixture-gpt'], {
    provider: 'openai', mode: 'responses', input: 2, output: 10, cacheRead: 0.1, tiers: [{ above: 272000, input: 4, output: 15 }],
  });
});

test('lookup normalizes case, dates and provider prefixes without fuzzy matching', () => {
  const models = trimCatalog(FULL);
  assert.equal(lookup(models, 'Fixture-Claude'), models['fixture-claude']);
  assert.equal(lookup(models, 'fixture-claude-20261101'), models['fixture-claude']);
  assert.equal(lookup(models, 'us.anthropic.fixture-claude'), models['fixture-claude']);
  assert.equal(lookup(models, 'openai/fixture-gpt'), models['fixture-gpt']);
  assert.equal(lookup(models, 'fixture-claud'), null);
  assert.equal(lookup(models, 'fixture-claude-mini'), null);
  assert.equal(lookup(models, null), null);
});

test('price follows the contract formula with cache reads, both write durations and multipliers', () => {
  const price = createPricer({ catalog: { models: trimCatalog(FULL) } });
  // 1000 input = 500 uncached + 200 read + 300 written (100 of them for 1 hour).
  const base = price(row({ input: 1000, cached: 200, cacheWrite: 300, cacheWrite1h: 100, output: 50 }));
  near(base.cost, (500 * 4 + 200 * 0.2 + 200 * 5 + 100 * 8 + 50 * 20) / 1e6);
  near(base.saved, 200 * (4 - 0.2) / 1e6);
  near(price(row({ input: 1000, output: 50, speed: 'fast' })).cost, (1000 * 4 + 50 * 20) * 2 / 1e6);
  near(price(row({ input: 1000, output: 50, speed: 'fast', geo: 'us' })).cost, (1000 * 4 + 50 * 20) * 2 * 1.1 / 1e6);
});

test('price switches to tier prices only above the threshold', () => {
  const price = createPricer({ catalog: { models: trimCatalog(FULL) } });
  near(price(row({ model: 'fixture-small', input: 100000, output: 10 })).cost, (100000 * 0.1 + 10 * 0.5) / 1e6);
  // Above 100k: tier input, read and 1 hour write; the 5 minute write has no tier price and keeps the base one.
  const above = price(row({ model: 'fixture-small', input: 100001, cached: 1, cacheWrite: 30, cacheWrite1h: 10, output: 10 }));
  near(above.cost, (99970 * 0.5 + 1 * 0.05 + 20 * 0.125 + 10 * 1 + 10 * 2.5) / 1e6);
  near(price(row({ model: 'fixture-gpt', input: 300000, cached: 100000, output: 10 })).cost, (200000 * 4 + 100000 * 0.1 + 10 * 15) / 1e6);
});

test('price handles unknown models, missing input, known cost and overrides', () => {
  const catalog = { models: trimCatalog(FULL) };
  const price = createPricer({ catalog, overrides: [{ model: 'fixture-claude', input: 1, cached: 0.5, output: 2 }, { model: 'local-model', input: 1, output: 1 }] });
  assert.deepEqual(price(row({ model: 'unknown', input: 10 })), { cost: null, saved: null });
  assert.deepEqual(price(row({ model: 'unknown', input: 10, knownCost: 0.25 })), { cost: 0.25, saved: null });
  assert.deepEqual(price(row({ input: null })), { cost: null, saved: null });
  const known = price(row({ model: 'fixture-gpt', input: 1000, cached: 1000, knownCost: 0.5 }));
  assert.equal(known.cost, 0.5);
  near(known.saved, 1000 * (2 - 0.1) / 1e6);
  // Overrides replace input, read and output but keep the catalog's write prices.
  near(price(row({ input: 1000, cached: 100, cacheWrite: 200, cacheWrite1h: 50, output: 10 })).cost,
    (700 * 1 + 100 * 0.5 + 150 * 5 + 50 * 8 + 10 * 2) / 1e6);
  near(price(row({ model: 'local-model', input: 100, cached: 50, output: 10 })).cost, (100 * 1 + 10 * 1) / 1e6);
});

test('the bundled catalog matches the official reference prices', () => {
  const { models, fetchedAt } = loadCatalog();
  assert.match(fetchedAt, /^\d{4}-\d{2}-\d{2}$/);
  const opus = lookup(models, 'claude-opus-5-5');
  assert.deepEqual([opus.input, opus.output, opus.cacheRead, opus.cacheWrite, opus.cacheWrite1h], [4, 20, 0.2, 5, 8]);
  const sol = lookup(models, 'gpt-6.1-sol');
  assert.deepEqual([sol.input, sol.cacheRead, sol.output, sol.tiers[0].above, sol.tiers[0].input, sol.tiers[0].output], [2, 0.1, 10, 272000, 4, 15]);
  const haiku = lookup(models, 'claude-haiku-5-5');
  assert.deepEqual([haiku.input, haiku.tiers[0].above, haiku.tiers[0].input], [0.1, 100000, 0.5]);
  assert.ok(lookup(models, 'claude-sonnet-5'));
  assert.ok(lookup(models, 'gpt-6-luna'));
});

function fakeFetch(body, headers = {}) {
  return async () => ({
    ok: true, status: 200,
    headers: { get: (name) => headers[name] ?? null },
    body: (async function* chunks() { yield Buffer.from(body); })(),
  });
}

test('refreshCatalog trims a good list and refuses small, oversized or failed ones', async () => {
  const many = {};
  for (let i = 0; i < 25; i++) many[`fixture-${i}`] = { litellm_provider: i % 2 ? 'openai' : 'anthropic', mode: 'chat', input_cost_per_token: M, output_cost_per_token: M };
  const catalog = await refreshCatalog(fakeFetch(JSON.stringify(many)));
  assert.equal(Object.keys(catalog.models).length, 25);
  await assert.rejects(refreshCatalog(fakeFetch(JSON.stringify(FULL))), /too few/);
  await assert.rejects(refreshCatalog(fakeFetch('{}', { 'content-length': String(26 * 1024 * 1024) })), /25 MB/);
  await assert.rejects(refreshCatalog(async () => ({ ok: false, status: 503 })), /503/);
});

test('dotted Claude versions and named free variants are priced, other unknown models are not', () => {
  const catalog = { models: {
    'claude-opus-4-6': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 },
    'gpt-4.1': { input: 2, output: 8 },
  } };
  const price = createPricer({ catalog });
  const row = (model) => ({ model, input: 1_000_000, cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: 100_000 });
  assert.equal(price(row('claude-opus-4.6')).cost, 7.5);
  assert.equal(price(row('gpt-4.1')).cost, 2.8);
  for (const model of ['openrouter/free', 'deepseek-v4-flash-free', 'nvidia/nemotron-3:free']) {
    assert.deepEqual(price(row(model)), { cost: 0, saved: 0 });
  }
  assert.deepEqual(price(row('freestyle-model')), { cost: null, saved: null });
  assert.deepEqual(price({ ...row('openrouter/free'), knownCost: 0.25 }), { cost: 0.25, saved: null });
});

test('a provider prefix, a date and a dotted version together still resolve', () => {
  const models = { 'claude-sonnet-4-5': { input: 3, output: 15 } };
  for (const id of ['anthropic/claude-sonnet-4.5', 'anthropic.claude-sonnet-4.5-20250929']) assert.equal(lookup(models, id), models['claude-sonnet-4-5']);
});

test('a pricer resolves each model once and keeps overrides per pricer', () => {
  const catalog = { models: { 'fixture-claude': { input: 1, output: 2 }, 'fixture-gpt': { input: 3, output: 4 } } };
  const price = createPricer({ catalog, overrides: [{ model: 'fixture-claude', input: 4, output: 8 }] });
  const row = (model) => ({ model, input: 1_000_000, output: 0 });
  assert.equal(price(row('fixture-claude')).cost, 4);
  assert.equal(price(row('fixture-gpt')).cost, 3);
  // A resolved entry is reused, so the catalog is not searched again for the same model.
  delete catalog.models['fixture-gpt'];
  assert.equal(price(row('fixture-gpt')).cost, 3);
  assert.equal(createPricer({ catalog })(row('fixture-gpt')).cost, null);
});

test('a prefixed, dotted and dated id finds a dated-only catalog entry', () => {
  const price = createPricer({ catalog: { models: { 'claude-sonnet-4-5-20250929': { input: 3, output: 15 } } } });
  const row = { model: 'anthropic/claude-sonnet-4.5-20250929', input: 1_000_000, cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0 };
  assert.equal(price(row).cost, 3);
});

test('trimCatalog keeps the 2.0 providers, prefers first-party prices and reads ranged tiers', () => {
  const models = trimCatalog({
    'gemini/fixture-gemini': { litellm_provider: 'gemini', mode: 'chat', input_cost_per_token: 1 * M, output_cost_per_token: 4 * M },
    'fixture-gemini': { litellm_provider: 'vertex_ai-language-models', mode: 'chat', input_cost_per_token: 9 * M, output_cost_per_token: 9 * M },
    'openrouter/x-ai/fixture-grok': { litellm_provider: 'openrouter', mode: 'chat', input_cost_per_token: 9 * M, output_cost_per_token: 9 * M },
    'xai/fixture-grok': { litellm_provider: 'xai', mode: 'chat', input_cost_per_token: 3 * M, output_cost_per_token: 15 * M },
    'us.anthropic.fixture-claude-v1:0': { litellm_provider: 'bedrock_converse', mode: 'chat', input_cost_per_token: 3 * M, output_cost_per_token: 15 * M },
    'dashscope/fixture-qwen': {
      litellm_provider: 'dashscope', mode: 'chat', tiered_pricing: [
        { input_cost_per_token: 1 * M, output_cost_per_token: 5 * M, cache_read_input_token_cost: 0.1 * M, range: [0, 32000] },
        { input_cost_per_token: 2 * M, output_cost_per_token: 9 * M, range: [32000, 128000] },
      ],
    },
    'fixture-unpriced': { litellm_provider: 'groq', mode: 'chat' },
  });
  assert.deepEqual(Object.keys(models), ['fixture-claude-v1:0', 'fixture-gemini', 'fixture-grok', 'fixture-qwen']);
  assert.equal(models['fixture-gemini'].provider, 'gemini');
  assert.equal(models['fixture-grok'].provider, 'xai');
  assert.deepEqual(models['fixture-qwen'], {
    provider: 'dashscope', mode: 'chat', input: 1, output: 5, cacheRead: 0.1, tiers: [{ above: 32000, input: 2, output: 9 }],
  });
});

test('the bundled catalog prices a model from each 2.0 provider', () => {
  const { models } = loadCatalog();
  const expected = {
    'gemini-2.5-pro': 'gemini', 'vertex_ai/claude-sonnet-4-5@20250929': 'vertex_ai-anthropic_models', 'x-ai/grok-code-fast-1': 'xai',
    'deepseek-chat': 'deepseek', 'moonshotai/kimi-k2.5': 'moonshot', 'qwen3-coder-plus': 'dashscope', 'devstral-medium-latest': 'mistral',
    'z-ai/glm-5': 'zai', 'groq/openai/gpt-oss-120b': 'groq', 'accounts/fireworks/models/deepseek-v3': 'fireworks_ai',
    'meta-llama/Llama-3.3-70B-Instruct-Turbo': 'together_ai', 'openrouter/deepseek/deepseek-v4-pro': 'deepseek',
    'us.anthropic.claude-sonnet-4-5-20250929-v1:0': 'bedrock_converse',
  };
  for (const [id, provider] of Object.entries(expected)) {
    const entry = lookup(models, id);
    assert.equal(entry?.provider, provider, id);
    assert.ok(entry.input > 0 && entry.output > 0, id);
  }
});

test('effort and mode suffixes fall back only when the exact id has no price', () => {
  const models = { 'fixture-gpt': { input: 1, output: 2 }, 'fixture-gpt-high': { input: 5, output: 6 }, 'fixture-claude': { input: 3, output: 4 } };
  assert.equal(lookup(models, 'fixture-gpt-high'), models['fixture-gpt-high']);
  for (const id of ['fixture-gpt-low', 'fixture-gpt-medium', 'fixture-gpt-xhigh', 'fixture-gpt-max', 'fixture-gpt-ultra', 'Fixture-GPT-Minimal']) assert.equal(lookup(models, id), models['fixture-gpt'], id);
  assert.equal(lookup(models, 'anthropic/fixture-claude-thinking'), models['fixture-claude']);
  assert.equal(lookup(models, 'fixture-claude-20261101-thinking-high'), models['fixture-claude']);
  for (const id of ['fixture-gpt-turbo', 'fixture-gpt-highest', 'fixture-unknown-high']) assert.equal(lookup(models, id), null, id);
  assert.deepEqual(createPricer({ catalog: { models } })({ model: 'fixture-unknown-high', input: 10, output: 1 }), { cost: null, saved: null });
});

test('ids Anthropic has retired keep its last list price, and the price list wins while it has a row', () => {
  const { models } = loadCatalog();
  // https://platform.claude.com/docs/en/about-claude/pricing on 2026-12-02, in USD per 1M tokens.
  for (const id of ['claude-opus-4-1-20250805', 'claude-opus-4-20250514', 'anthropic/claude-opus-4.1']) {
    const opus = lookup(models, id);
    assert.deepEqual([opus.input, opus.output, opus.cacheWrite, opus.cacheWrite1h, opus.cacheRead], [15, 75, 18.75, 30, 1.5], id);
  }
  const sonnet = lookup(models, 'claude-sonnet-4-20250514');
  assert.deepEqual([sonnet.input, sonnet.output, sonnet.cacheWrite, sonnet.cacheWrite1h, sonnet.cacheRead], [3, 15, 3.75, 6, 0.3]);
  // 100,000 input of which 60,000 read and 20,000 written, and 1,000 output: (20000 * 15 + 60000 * 1.5 + 20000 * 18.75 + 1000 * 75) / 1M
  assert.equal(createPricer()({ model: 'claude-opus-4-1-20250805', input: 100000, cached: 60000, cacheWrite: 20000, output: 1000 }).cost, 0.84);
  const listed = { 'claude-opus-4-1': { input: 1, output: 2 } };
  assert.equal(lookup(listed, 'claude-opus-4-1-20250805'), listed['claude-opus-4-1']);
  // Anthropic's pricing page no longer lists these, so nothing is kept for them.
  for (const id of ['claude-3-7-sonnet-20250219', 'claude-3-opus-20240229']) assert.equal(lookup({}, id), null, id);
  // A kept price is never read as the user's own price for the model.
  const price = createPricer({ catalog: { models: {} }, overrides: [{ model: 'other', input: 1, output: 1 }] });
  assert.equal(price({ model: 'claude-opus-4-20250514', input: 1e6, output: 0 }).cost, 15);
});

test('catalog trimming retains only valid cache minimums', () => {
  const entry = { litellm_provider: 'openai', mode: 'chat', input_cost_per_token: 0.000001 };
  const models = trimCatalog({ good: { ...entry, minCacheTokens: 2048 }, bad: { ...entry, minCacheTokens: -1 }, fractional: { ...entry, minCacheTokens: 1.5 } });
  assert.equal(models.good.minCacheTokens, 2048);
  assert.equal(models.bad.minCacheTokens, undefined);
  assert.equal(models.fractional.minCacheTokens, undefined);
});

test('refreshed cache minimum reaches advice', async () => {
  const { logAdvice } = require('../desktop/advice.cjs');
  const entries = {};
  for (let i = 0; i < 25; i++) entries[`fixture-${i}`] = { litellm_provider: 'openai', mode: 'chat', input_cost_per_token: M,
    output_cost_per_token: M, minCacheTokens: 2048 };
  const catalog = await refreshCatalog(fakeFetch(JSON.stringify(entries)));
  const now = Date.parse('2026-01-01T00:00:00Z');
  const row = { source: 'claude-code', session: 'fixture', model: 'fixture-0', input: 1500, cached: 100, output: 100, at: new Date(now).toISOString() };
  assert.deepEqual(logAdvice([row], catalog.models, now), []);
  assert.equal(logAdvice([{ ...row, input: 2048 }], catalog.models, now)[0].thresholds.minimums[0], 2048);
});
