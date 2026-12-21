'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SOURCE = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const BUNDLED = path.join(__dirname, 'prices.json');
// Earlier providers win when two keys trim to the same id, so first-party prices beat clouds and hosts.
const PROVIDERS = ['anthropic', 'openai', 'gemini', 'xai', 'deepseek', 'moonshot', 'dashscope', 'mistral', 'codestral', 'zai',
  'bigmodel', 'vertex_ai-language-models', 'vertex_ai', 'vertex_ai-anthropic_models', 'vertex_ai-openai_models',
  'vertex_ai-deepseek_models', 'vertex_ai-moonshot_models', 'vertex_ai-qwen_models', 'vertex_ai-mistral_models',
  'vertex_ai-zai_models', 'bedrock_converse', 'bedrock', 'groq', 'fireworks_ai', 'together_ai', 'openrouter'];
const MODES = new Set(['chat', 'responses', 'embedding']);
const MAX_BYTES = 25 * 1024 * 1024;
const TIMEOUT_MS = 20000;
const MIN_MODELS = 20;
// The longer name comes first so "_above_1hr" is not read as a tier of the 5 minute write price.
const FIELD = /^(cache_creation_input_token_cost_above_1hr|cache_creation_input_token_cost|cache_read_input_token_cost|input_cost_per_token|output_cost_per_token)(?:_above_(\d+)k_tokens)?$/;
const NAMES = {
  input_cost_per_token: 'input',
  output_cost_per_token: 'output',
  cache_read_input_token_cost: 'cacheRead',
  cache_creation_input_token_cost: 'cacheWrite',
  cache_creation_input_token_cost_above_1hr: 'cacheWrite1h',
};
// LiteLLM key prefixes, Bedrock geo prefixes (us., eu., global., ...) and the vendor names OpenRouter ids use.
const PREFIX = new RegExp(String.raw`^(?:(?:[a-z]+(?:-gov)?\.)?anthropic\.|(?:${['anthropic', 'openai', 'gemini', 'vertex_ai', 'xai', 'x-ai',
  'deepseek', 'moonshot', 'moonshotai', 'dashscope', 'qwen', 'mistral', 'mistralai', 'codestral', 'zai', 'z-ai', 'bigmodel', 'google',
  'groq', 'fireworks_ai', 'together_ai', 'openrouter', 'bedrock'].join('|')})/)+`);
const DATE = /-\d{8}$/;
// Effort and mode suffixes some tools append to the model id.
const SUFFIX = /(?:-(?:minimal|low|medium|high|xhigh|max|ultra|thinking))+$/;
const FREE = /(?:^|[/:-])free$/i;
// Models Anthropic has retired leave the price list, and old logs still name them. Their last list prices stay here, from
// https://platform.claude.com/docs/en/about-claude/pricing on 2026-12-02. The price list wins while it has a row.
const OPUS_4 = { provider: 'anthropic', mode: 'chat', input: 15, output: 75, cacheWrite: 18.75, cacheWrite1h: 30, cacheRead: 1.5 };
const SONNET_4 = { provider: 'anthropic', mode: 'chat', input: 3, output: 15, cacheWrite: 3.75, cacheWrite1h: 6, cacheRead: 0.3 };
const RETIRED = { 'claude-opus-4-1': OPUS_4, 'claude-opus-4': OPUS_4, 'claude-sonnet-4': SONNET_4, 'claude-sonnet-4-5': SONNET_4 };

// LiteLLM prices are USD per token. Rounding removes float noise from the conversion to USD per 1M.
function perMillion(value) {
  return Number((value * 1e6).toPrecision(12));
}

function trimEntry(entry) {
  const result = { provider: entry.litellm_provider, mode: entry.mode };
  if (Number.isSafeInteger(entry.minCacheTokens) && entry.minCacheTokens > 0) result.minCacheTokens = entry.minCacheTokens;
  const tiers = new Map();
  // DashScope lists its long prompt tiers as ranges in tiered_pricing instead of _above_ fields.
  const ranges = (Array.isArray(entry.tiered_pricing) ? entry.tiered_pricing : []).filter((t) => Number.isFinite(t?.range?.[0]));
  for (const [fields, start] of [[entry, 0], ...ranges.map((t) => [t, t.range[0]])]) {
    for (const [field, value] of Object.entries(fields)) {
      const match = FIELD.exec(field);
      if (!match || typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue;
      const above = match[2] ? Number(match[2]) * 1000 : start;
      const target = above ? tiers.get(above) || tiers.set(above, { above }).get(above) : result;
      target[NAMES[match[1]]] = perMillion(value);
    }
  }
  if (tiers.size) result.tiers = [...tiers.values()].sort((a, b) => a.above - b.above);
  const special = entry.provider_specific_entry;
  if (special && typeof special === 'object') {
    for (const name of ['us', 'fast']) if (typeof special[name] === 'number' && special[name] > 0) result[name] = special[name];
  }
  return result;
}

function trimCatalog(full) {
  const models = {};
  const ranks = {};
  for (const [key, entry] of Object.entries(full || {})) {
    const rank = PROVIDERS.indexOf(entry?.litellm_provider);
    if (rank < 0 || !MODES.has(entry.mode)) continue;
    const trimmed = trimEntry(entry);
    if (trimmed.input === undefined) continue;
    const id = key.replace(PREFIX, '');
    // A higher ranked provider wins, and for the same provider a bare key wins over a prefixed copy.
    if (models[id] && (rank > ranks[id] || (rank === ranks[id] && id !== key))) continue;
    models[id] = trimmed;
    ranks[id] = rank;
  }
  const sorted = {};
  // Code unit order, not locale order, so the bundled file is the same on every machine.
  for (const id of Object.keys(models).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) sorted[id] = models[id];
  return sorted;
}

function loadCatalog(file = BUNDLED) {
  const catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { source: catalog.source || SOURCE, fetchedAt: catalog.fetchedAt || null, models: catalog.models || {} };
}

// Exact id, then lower case, then without a trailing date, then without a provider prefix, and only then
// without an effort or mode suffix. Nothing fuzzier. kept holds prices for ids the list no longer has.
function lookup(models, id, kept = RETIRED) {
  if (typeof id !== 'string' || !id) return null;
  const lower = id.toLowerCase();
  // Some tools write Claude versions with a dot (claude-opus-4.6) where the list uses a dash.
  const dashed = lower.replace(/(\d)\.(\d)/g, '$1-$2');
  const bare = lower.replace(PREFIX, '').replace(DATE, '');
  const unprefixed = lower.replace(PREFIX, '');
  const names = [id, lower, lower.replace(DATE, ''), unprefixed, bare, dashed, bare.replace(/(\d)\.(\d)/g, '$1-$2'),
    unprefixed.replace(/(\d)\.(\d)/g, '$1-$2')];
  const all = [...names, ...names.map((name) => name.replace(SUFFIX, '').replace(DATE, ''))];
  for (const table of [models, kept]) {
    for (const name of all) if (Object.hasOwn(table, name)) return table[name];
  }
  return null;
}

function count(value) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function costOf(entry, row) {
  // A session total sums many calls, so its size says nothing about any one prompt and it pays the base price.
  const tier = row.granularity === 'session' ? null : (entry.tiers || []).filter((t) => t.above < row.input).at(-1);
  const p = tier ? { ...entry, ...tier } : entry;
  const cached = count(row.cached);
  const write = count(row.cacheWrite);
  const write1h = Math.min(count(row.cacheWrite1h), write);
  const uncached = Math.max(0, row.input - cached - write);
  const read = p.cacheRead ?? p.input;
  const write5m = p.cacheWrite ?? p.input;
  let cost = (uncached * p.input + cached * read + (write - write1h) * write5m
    + write1h * (p.cacheWrite1h ?? write5m) + count(row.output) * p.output) / 1e6;
  if (row.speed === 'fast' && entry.fast) cost *= entry.fast;
  if (row.geo === 'us' && entry.us) cost *= entry.us;
  return { cost, saved: cached * (p.input - read) / 1e6 };
}

// overrides: [{ model, input, cached, output }] in USD per 1M. They replace the catalog's input, cache read and
// output prices (tiers included) and keep its cache write prices and multipliers.
function createPricer({ catalog = loadCatalog(), overrides = [] } = {}) {
  const custom = {};
  for (const o of overrides) {
    if (o && typeof o.model === 'string' && Number.isFinite(o.input) && Number.isFinite(o.output)) custom[o.model] = o;
  }
  // Reprice prices every stored row, so each model's entry is resolved once per pricer.
  const entries = new Map();
  function entryFor(model) {
    if (!entries.has(model)) entries.set(model, resolve(model));
    return entries.get(model);
  }
  function resolve(model) {
    const base = lookup(catalog.models, model);
    const override = lookup(custom, model, {});
    if (!override) return base;
    const { tiers, ...rest } = base || {};
    return { ...rest, input: override.input, output: override.output, cacheRead: Number.isFinite(override.cached) ? override.cached : undefined };
  }
  function price(row) {
    const known = Number.isFinite(row.knownCost) ? row.knownCost : null;
    const entry = entryFor(row.model);
    // Providers name their no-cost variants explicitly (openrouter/free, deepseek-v4-flash-free, ...:free).
    if (!entry && known === null && FREE.test(row.model ?? '')) return { cost: 0, saved: 0 };
    if (!entry || !Number.isFinite(entry.input) || !Number.isFinite(entry.output) || !Number.isFinite(row.input)) {
      return { cost: known, saved: null };
    }
    const result = costOf(entry, row);
    return known === null ? result : { cost: known, saved: result.saved };
  }
  // Whether a price the owner typed sets this model's cost.
  price.custom = model => Boolean(lookup(custom, model, {}));
  return price;
}

async function readCapped(response) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (declared > MAX_BYTES) throw new Error('The price list is larger than 25 MB.');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('The price list is larger than 25 MB.');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

// Resolves with a trimmed catalog or rejects, so the caller keeps its last good copy.
async function refreshCatalog(fetchImpl = fetch) {
  const response = await fetchImpl(SOURCE, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`The price list returned HTTP ${response.status}.`);
  const models = trimCatalog(JSON.parse(await readCapped(response)));
  if (Object.keys(models).length < MIN_MODELS) throw new Error('The price list has too few models.');
  return { source: SOURCE, fetchedAt: new Date().toISOString().slice(0, 10), models };
}

let bundled = null;
// Prices one row with the bundled catalog and no overrides.
function price(row) {
  bundled ||= createPricer();
  return bundled(row);
}

module.exports = { SOURCE, BUNDLED, trimCatalog, loadCatalog, lookup, costOf, createPricer, price, refreshCatalog };
