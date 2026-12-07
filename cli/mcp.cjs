"use strict";
const query = require("../desktop/query.cjs");
const { SOURCES, LIMIT_SOURCES } = require("../desktop/sources.cjs");
const models = require("../desktop/prices.json").models;
const { version } = require("../package.json");
const { openReport } = require("./report-output.cjs");
const { readReportAccounts, resolveServer, UnknownServer } = require("../desktop/server-report.cjs");

const server = { type: "string", description: "Configured server label, or local for this computer." };

const tools = [
  { name: "limits", description: "Current limit readings without account labels.", inputSchema: { type: "object", properties: { server }, additionalProperties: false } },
  { name: "usage_today", description: "Usage for the current local day.", inputSchema: { type: "object", properties: { server }, additionalProperties: false } },
  { name: "usage_range", description: "Daily usage for an inclusive local date range. Models outside the bundled price list show as null and are counted in unidentifiedModelRows.", inputSchema: { type: "object", properties: { since: { type: "string", format: "date" }, until: { type: "string", format: "date" }, server }, required: ["since", "until"], additionalProperties: false } },
  { name: "top_models", description: "Usage by model for an inclusive local date range. Models outside the bundled price list show as null and are counted in unidentifiedModelRows.", inputSchema: { type: "object", properties: { since: { type: "string", format: "date" }, until: { type: "string", format: "date" }, server }, required: ["since", "until"], additionalProperties: false } }
];
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const keys = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key));
const validDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const safeModel = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:\/-]{0,255}$/.test(value) && Object.hasOwn(models, value) ? value : null;
const safeTool = value => SOURCES.some(source => source.id === value) || value === "relay" ? value : null;
const safeTime = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) && Number.isFinite(Date.parse(value)) ? value : null;
const number = value => typeof value === "number" && Number.isFinite(value) ? value : null;
function day(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
const missingFields = ["missingInput", "missingCached", "missingOutput"];
const componentFields = ["cacheWrite", "cacheWrite1h", "reasoning"];
function safeUsage(row) {
  const result = { day: validDate(row.day) ? row.day : null, tool: safeTool(row.tool), model: safeModel(row.model), input: number(row.input), cached: number(row.cached), output: number(row.output), cost: number(row.cost), unpriced: number(row.unpriced), partial: row.partial === true };
  for (const field of missingFields) if (Number.isSafeInteger(row[field]) && row[field] > 0) result[field] = row[field];
  for (const field of componentFields) if (number(row[field]) !== null && row[field] > 0) result[field] = row[field];
  return result;
}
function addCount(item, field, amount) {
  const total = (item[field] ?? 0) + amount;
  if (!Number.isSafeInteger(total)) throw new RangeError("Usage total is not a safe integer.");
  item[field] = total;
}
function addUsage(item, row) {
  for (const field of ["input", "cached", "output", "unpriced"]) addCount(item, field, row[field] ?? 0);
  for (const field of [...missingFields, ...componentFields]) if (row[field]) addCount(item, field, row[field]);
  if (row.cost !== null) {
    const cost = (item.cost ?? 0) + row.cost;
    if (!Number.isFinite(cost)) throw new RangeError("Usage cost is not finite.");
    item.cost = cost;
  }
  item.partial = item.cost !== null && item.unpriced > 0;
}
function aggregateUsage(rows, name) {
  const totals = new Map();
  for (const row of rows) {
    const key = name === "top_models" ? JSON.stringify(row.model) : JSON.stringify([row.day, row.tool, row.model]);
    const item = totals.get(key) ?? { ...(name === "top_models" ? {} : { day: row.day, tool: row.tool }), model: row.model, input: 0, cached: 0, output: 0, cost: null, unpriced: 0, partial: false };
    addUsage(item, row);
    totals.set(key, item);
  }
  return [...totals.values()];
}
function report(name, args, db) {
  if (name === "limits") return query.limits(db, args).map(row => ({
    provider: Object.hasOwn(LIMIT_SOURCES, row.provider) ? row.provider : null,
    window: typeof row.window === "string" && (/^\d+(?:\.\d+)? hour$/.test(row.window) || ["weekly", "premium requests"].includes(row.window)) ? row.window : null,
    usedPercent: number(row.usedPercent), used: number(row.used), entitlement: number(row.entitlement), unlimited: row.unlimited === true, resetsAt: safeTime(row.resetsAt), readAt: safeTime(row.readAt), runOutAt: safeTime(row.runOutAt),
    kind: ["actual", "estimate"].includes(row.kind) ? row.kind : null, usedSince: row.usedSince === true, unverified: row.unverified === true
  }));
  const today = day(new Date());
  const rows = query.daily(db, name === "usage_today" ? { ...args, since: today, until: today } : args).map(safeUsage);
  const unidentifiedModelRows = rows.filter(row => row.model === null).length;
  const result = aggregateUsage(rows, name);
  if (name === "top_models") result.sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1));
  return { rows: result, unidentifiedModelRows };
}
const validId = id => id === null || typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
function validRequest(request) {
  return keys(request, ["jsonrpc", "id", "method", "params"]) && request.jsonrpc === "2.0" && typeof request.method === "string" && (!Object.hasOwn(request, "id") || validId(request.id));
}
function serve(input = process.stdin, output = process.stdout) {
  let state = "new", buffer = Buffer.alloc(0), oversized = false, blocked = false;
  const send = value => { blocked = !output.write(JSON.stringify(value) + "\n"); };
  const error = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });
  function initialize(request) {
    const { id } = request;
    if (state !== "new" || !keys(request.params, ["protocolVersion", "capabilities", "clientInfo", "_meta"]) || (Object.hasOwn(request.params, "_meta") && !object(request.params._meta)) || typeof request.params.protocolVersion !== "string" || !object(request.params.capabilities) || !object(request.params.clientInfo)) return error(id, -32602, "Invalid initialization");
    const supported = ["2025-11-25", "2025-06-18", "2024-11-05"];
    state = "initializing";
    return send({ jsonrpc: "2.0", id, result: { protocolVersion: supported.includes(request.params.protocolVersion) ? request.params.protocolVersion : supported[0], capabilities: { tools: {} }, serverInfo: { name: "usage-harbor", version } } });
  }
  const PLAIN_LEDGER_ERRORS = new Set(["Ledger not found.", "Open Usage Harbor once to update its data."]);
  function callTool(request) {
    const { id } = request;
    if (!keys(request.params, ["name", "arguments", "_meta"]) || (Object.hasOwn(request.params ?? {}, "_meta") && !object(request.params._meta)) || typeof request.params.name !== "string" || !tools.some(tool => tool.name === request.params.name)) return error(id, -32602, "Invalid tool");
    const { name } = request.params, args = Object.hasOwn(request.params, "arguments") ? request.params.arguments : {};
    const range = name === "usage_range" || name === "top_models";
    if (!keys(args, range ? ["since", "until", "server"] : ["server"]) ||
        (Object.hasOwn(args, "server") && (typeof args.server !== "string" || !args.server)) ||
        (range && (!validDate(args.since) || !validDate(args.until) || args.since > args.until))) return error(id, -32602, "Invalid arguments");
    try {
      const directory = require("./usage-harbor.cjs").dataDirectory();
      const scope = args.server === undefined ? undefined : resolveServer(readReportAccounts(directory), args.server);
      const db = openReport(directory);
      let result;
      try { result = report(name, { ...args, server: scope }, db); } finally { db.close(); }
      if (scope) result = { ...(Array.isArray(result) ? { rows: result } : result), excluded: scope.excluded };
      return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } });
    } catch (err) {
      if (err instanceof UnknownServer) return error(id, -32602, err.message);
      const text = err instanceof query.LedgerMissing || PLAIN_LEDGER_ERRORS.has(err?.message) ? err.message : "Unable to read the ledger.";
      return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } });
    }
  }
  function notify(request) {
    if (request.method === "notifications/initialized" && state === "initializing" && (!Object.hasOwn(request, "params") || keys(request.params, ["_meta"]) && (!Object.hasOwn(request.params, "_meta") || object(request.params._meta)))) state = "ready";
  }
  function simpleRequest(request) {
    const { id } = request;
    const params = Object.hasOwn(request, "params") ? request.params : {};
    const listing = request.method === "tools/list";
    if (!keys(params, listing ? ["_meta", "cursor"] : ["_meta"]) || (Object.hasOwn(params, "_meta") && !object(params._meta)) || (Object.hasOwn(params, "cursor") && typeof params.cursor !== "string")) return error(id, -32602, "Invalid parameters");
    return send({ jsonrpc: "2.0", id, result: listing ? { tools } : {} });
  }
  function handle(line) {
    const text = line.toString("utf8");
    if (/^[ \t\r]*$/.test(text)) return;
    let request;
    try { request = JSON.parse(text); } catch { return error(null, -32700, "Parse error"); }
    if (!validRequest(request)) return error(object(request) && validId(request.id) ? request.id : null, -32600, "Invalid request");
    const { id } = request;
    if (!Object.hasOwn(request, "id")) return notify(request);
    if (request.method === "initialize") return initialize(request);
    if (request.method === "ping") return simpleRequest(request);
    if (state !== "ready") return error(id, -32002, "Server not initialized");
    if (request.method === "tools/list") return simpleRequest(request);
    if (request.method !== "tools/call") return error(id, -32601, "Method not found");
    return callTool(request);
  }
  async function readChunk(chunk) {
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      const part = chunk.subarray(start, end);
      if (oversized || buffer.length + part.length > 65536) error(null, -32600, "Input too large");
      else handle(Buffer.concat([buffer, part]));
      buffer = Buffer.alloc(0); oversized = false; start = end + 1;
      if (blocked) {
        await new Promise(resolve => output.once("drain", resolve));
        blocked = false;
      }
    }
    const rest = chunk.subarray(start);
    if (!oversized && buffer.length + rest.length <= 65536) buffer = Buffer.concat([buffer, rest]);
    else { buffer = Buffer.alloc(0); oversized = true; }
  }
  async function read() {
    for await (const chunk of input) await readChunk(chunk);
    if (buffer.length || oversized) error(null, -32600, "Incomplete input");
  }
  read().catch(() => { process.exitCode = 1; });
}
module.exports = { serve };
