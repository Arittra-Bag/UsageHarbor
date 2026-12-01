'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SOURCE = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const BUNDLED = path.join(__dirname, 'prices.json');
const PROVIDERS = new Set(['anthropic', 'openai']);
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
const PREFIX = /^(?:us\.anthropic\.|anthropic\.|anthropic\/|openai\/)/;
const DATE = /-\d{8}$/;
const FREE = /(?:^|[/:-])free$/i;

// LiteLLM prices are USD per token. Rounding removes float noise from the conversion to USD per 1M.
function perMillion(value) {
  return Number((value * 1e6).toPrecision(12));
}

function trimEntry(entry) {
  const result = { provider: entry.litellm_provider, mode: entry.mode };
  const tiers = new Map();
  for (const [field, value] of Object.entries(entry)) {
    const match = FIELD.exec(field);
    if (!match || typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue;
    const target = match[2] ? tiers.get(match[2]) || tiers.set(match[2], { above: Number(match[2]) * 1000 }).get(match[2]) : result;
    target[NAMES[match[1]]] = perMillion(value);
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
  for (const [key, entry] of Object.entries(full || {})) {
    if (!entry || !PROVIDERS.has(entry.litellm_provider) || !MODES.has(entry.mode)) continue;
    if (typeof entry.input_cost_per_token !== 'number') continue;
    const id = key.replace(PREFIX, '');
    // A bare key wins over a prefixed copy of the same model.
    if (models[id] && id !== key) continue;
    models[id] = trimEntry(entry);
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

// Exact id, then lower case, then without a trailing date, then without a provider prefix. Nothing fuzzier.
function lookup(models, id) {
  if (typeof id !== 'string' || !id) return null;
  const lower = id.toLowerCase();
  // Some tools write Claude versions with a dot (claude-opus-4.6) where the list uses a dash.
  const dashed = lower.replace(/(\d)\.(\d)/g, '$1-$2');
  const bare = lower.replace(PREFIX, '').replace(DATE, '');
  const unprefixed = lower.replace(PREFIX, '');
  for (const name of [id, lower, lower.replace(DATE, ''), unprefixed, bare, dashed, bare.replace(/(\d)\.(\d)/g, '$1-$2'),
    unprefixed.replace(/(\d)\.(\d)/g, '$1-$2')]) {
    if (Object.hasOwn(models, name)) return models[name];
  }
  return null;
}

function count(value) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function costOf(entry, row) {
  const tier = (entry.tiers || []).filter((t) => t.above < row.input).at(-1);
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
    const override = lookup(custom, model);
    if (!override) return base;
    const { tiers, ...rest } = base || {};
    return { ...rest, input: override.input, output: override.output, cacheRead: Number.isFinite(override.cached) ? override.cached : undefined };
  }
  return function price(row) {
    const known = Number.isFinite(row.knownCost) ? row.knownCost : null;
    const entry = entryFor(row.model);
    // Providers name their no-cost variants explicitly (openrouter/free, deepseek-v4-flash-free, ...:free).
    if (!entry && known === null && FREE.test(row.model ?? '')) return { cost: 0, saved: 0 };
    if (!entry || !Number.isFinite(entry.input) || !Number.isFinite(entry.output) || !Number.isFinite(row.input)) {
      return { cost: known, saved: null };
    }
    const result = costOf(entry, row);
    return known === null ? result : { cost: known, saved: result.saved };
  };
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
  if (Object.keys(models).length < MIN_MODELS) throw new Error('The price list has too few Anthropic and OpenAI models.');
  return { source: SOURCE, fetchedAt: new Date().toISOString().slice(0, 10), models };
}

let bundled = null;
// Prices one row with the bundled catalog and no overrides.
function price(row) {
  bundled ||= createPricer();
  return bundled(row);
}

module.exports = { SOURCE, BUNDLED, trimCatalog, loadCatalog, lookup, createPricer, price, refreshCatalog };
