'use strict';
// Parts ported from CodeBurn (https://github.com/getagentseal/codeburn), MIT License, Copyright (c) 2026 AgentSeal.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { BATCH, exists, collect, extraRoots, iso, count, project, newSummary, identityOf } = require('./jsonl.cjs');

// DeepSeek Harness keeps <DSH_HOME or ~/.dsh>/sessions/<project>/<session>/session[.vN].jsonl[.zstd]. A migration
// writes a new generation beside the old ones, so only the highest is read. Versions this reader was not checked
// against are skipped, since a bump means an event's meaning changed.
const LOG = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd)?$/;
const VERSIONS = new Set([0, 1, 2, 3, 4]);
const MAX = 256 * 1024 * 1024;

const generation = (name) => {
  const match = LOG.exec(name);
  return match ? Number(match[1] ?? 0) : null;
};
const text = (value) => (typeof value === 'string' && value ? value : null);

// Complete zstd frames in buf (RFC 8878 frame and block headers). DSH appends one frame per write and Node decodes one
// frame per call. A torn last frame from a crashed write is left out.
function frames(buf) {
  const out = [];
  let at = 0;
  while (buf.length - at >= 6) {
    if (buf.readUInt32LE(at) !== 0xfd2fb528) throw new Error('zstd magic');
    const fhd = buf[at + 4];
    const single = fhd & 32;
    // Frame content size field: 1 << (fhd >> 6) bytes, or one byte for a single segment frame that leaves the flag at 0.
    let fcs = single ? 1 : 0;
    if (fhd >> 6) fcs = 1 << (fhd >> 6);
    let pos = at + 5 + (single ? 0 : 1) + [0, 1, 2, 4][fhd & 3] + fcs;
    for (;;) {
      if (pos + 3 > buf.length) return out;
      const block = buf.readUIntLE(pos, 3);
      const type = (block >> 1) & 3;
      if (type === 3) throw new Error('zstd block');
      pos += 3 + (type === 1 ? 1 : block >>> 3);
      if (block & 1) break;
    }
    if (fhd & 4) pos += 4;
    if (pos > buf.length) return out;
    out.push(buf.subarray(at, pos));
    at = pos;
  }
  return out;
}

function read(file) {
  const buf = fs.readFileSync(file);
  if (!file.endsWith('.zstd')) return buf.toString('utf8');
  const parts = [];
  let total = 0;
  for (const frame of frames(buf)) {
    parts.push(zlib.zstdDecompressSync(frame, { maxOutputLength: MAX }));
    total += parts.at(-1).length;
    if (total > MAX) throw new Error('too large');
  }
  return Buffer.concat(parts).toString('utf8');
}

// One row per billed model attempt. The first attempt of a step keeps dsh:<session>:<turn>:<step>, a retry adds
// :attempt:<n>. A forked session replays its parent's log first, and those calls belong to the parent.
function parse(data, file, skip) {
  const events = [];
  for (const line of data.split('\n')) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event && typeof event === 'object') events.push(event);
      else skip();
    } catch {
      skip();
    }
  }
  const header = events[0];
  const version = header?.version;
  if (header?.type !== 'session' || version !== generation(path.basename(file)) || !VERSIONS.has(version)) throw new Error('header');
  let cut = version <= 1 && text(header.parentSession) && Number.isSafeInteger(header.seedLength) ? header.seedLength - 1 : -1;
  if (version >= 2) {
    const marks = events.filter((event) => event.type === 'session/end-seed' && event.data?.inherited === true && Number.isSafeInteger(event.seq));
    // A seeded session without its marker (or the reverse) cannot tell inherited calls from its own.
    if ((header.isSeeded === true) !== (marks.length > 0)) throw new Error('seed');
    cut = marks.length ? marks.at(-1).seq : -1;
  }
  const session = text(header.id) ?? path.basename(path.dirname(file));
  let requested = { model: null, provider: null };
  let context = null;
  let turn = 0;
  const steps = new Map();
  const open = new Map();
  for (const event of events.slice(1)) {
    const data = event.data ?? {};
    if (event.type === 'request/header') {
      const config = data.header?.config;
      if (text(config?.model)) {
        if (config.model !== requested.model) context = null;
        requested = { model: config.model, provider: text(config.provider) };
      }
      continue;
    }
    if (event.type === 'request/context') {
      if (text(data.model)) context = { model: data.model, provider: text(data.provider) };
      continue;
    }
    if (Number.isSafeInteger(event.seq) && event.seq <= cut) continue;
    if (event.type === 'turn/start') {
      turn = data.turn ?? turn;
      continue;
    }
    const key = `${data.turn ?? turn}:${data.step ?? 0}`;
    if (event.type === 'llm/retry-started') {
      open.delete(key);
      continue;
    }
    let usage;
    let final = true;
    let route = context ?? requested;
    if (version <= 1 && event.type === 'assistant/chunk' && data.chunk?.type === 'usage') {
      usage = data.chunk.usage;
      final = false;
    } else if (event.type === 'assistant/message') {
      usage = data.usage ?? (version >= 2 ? streamUsage(data.stream) : undefined);
      if (text(data.message?.source?.model)) route = { model: data.message.source.model, provider: text(data.message.source.provider) };
    } else if (version >= 2 && event.type === 'assistant/attempt') {
      usage = streamUsage(data.stream);
    } else continue;
    if (!usage || typeof usage !== 'object') continue;
    const seen = { usage, time: event.time, route, final };
    const list = steps.get(key) ?? steps.set(key, []).get(key);
    // The usage sample and the final message of one call fill the same slot. Only retry-started opens a new one.
    if (open.has(key)) {
      if (!list[open.get(key)].final || final) list[open.get(key)] = seen;
    } else {
      list.push(seen);
      open.set(key, list.length - 1);
    }
  }
  const rows = [];
  let agent = null;
  if (Number.isSafeInteger(header.delegationDepth)) agent = header.delegationDepth > 0 ? 'subagent' : 'main';
  for (const [key, list] of steps) {
    list.forEach(({ usage, time, route }, attempt) => {
      const fresh = count(usage.inputTokens);
      const output = count(usage.outputTokens);
      const read = count(usage.cacheReadTokens) ?? 0;
      const write = count(usage.cacheWriteTokens) ?? 0;
      if (!fresh && !output && !read && !write) return;
      const at = iso(time) ?? iso(header.createdAt);
      if (!at) return skip();
      rows.push({
        source: 'deepseek-harness',
        extId: `dsh:${session}:${key}${attempt ? ':attempt:' + (attempt + 1) : ''}`,
        at,
        provider: route.provider ?? 'deepseek',
        model: route.model,
        client: 'DeepSeek Harness',
        project: project(header.cwd),
        branch: null,
        session,
        endpoint: 'dsh',
        status: 200,
        milliseconds: null,
        input: fresh === null ? null : fresh + read + write,
        cached: read,
        cacheWrite: write,
        cacheWrite1h: 0,
        // Reasoning is already inside outputTokens.
        output,
        reasoning: count(usage.reasoningTokens),
        speed: null,
        geo: null,
        keyHint: null,
        knownCost: null,
        agent,
      });
    });
  }
  return rows;
}

function streamUsage(stream) {
  if (!Array.isArray(stream)) return undefined;
  return stream.findLast((record) => record?.type === 'chunk' && record.chunk?.type === 'usage')?.chunk.usage;
}

// The highest generation in the file's session folder, so an older snapshot never stands in for the current log.
function newest(file) {
  try {
    return Math.max(...fs.readdirSync(path.dirname(file)).map(generation).filter((value) => value !== null));
  } catch {
    return -1;
  }
}

async function importDeepSeek({ home, env, state, commit, onProgress, only, extra }) {
  const sessions = (base) => path.join(base, 'sessions');
  const roots = [
    { dir: sessions(env?.DSH_HOME || path.join(home, '.dsh')), account: null },
    ...extraRoots(extra, 'deepseek-harness', (base) => [sessions(base), sessions(path.join(base, '.dsh'))]),
  ].filter((root) => exists(root.dir));
  const summary = newSummary('deepseek-harness', 'DeepSeek Harness', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, ['.jsonl', '.jsonl.zstd'], only);
  const files = [...accounts.keys()].filter((file) => {
    const version = generation(path.basename(file));
    return version !== null && version === newest(file);
  });
  let done = 0;
  for (const file of files) {
    done++;
    const key = `deepseek-harness:${file}`;
    summary.keys.push(key);
    summary.files++;
    let rows;
    let fileState;
    try {
      const stat = fs.statSync(file);
      const identity = identityOf(file, stat);
      const previous = state[key];
      if (previous?.identity === identity && previous.size === stat.size && previous.mtimeMs === stat.mtimeMs) continue;
      if (stat.size > MAX) throw new Error('too large');
      // The whole log is read again when it grows. Ids keep calls already stored from counting twice.
      rows = parse(read(file), file, () => summary.skipped++);
      summary.bytes += stat.size;
      fileState = { size: stat.size, mtimeMs: stat.mtimeMs, identity };
    } catch {
      summary.skipped++;
      continue;
    }
    for (const row of rows) {
      row.account = accounts.get(file) ?? null;
      summary.rows++;
      if (!summary.lastAt || row.at > summary.lastAt) summary.lastAt = row.at;
    }
    // The file's state goes with its last batch, so a stop part way reads the whole file again next run.
    for (let at = 0; at === 0 || at < rows.length; at += BATCH) {
      await commit({ rows: rows.slice(at, at + BATCH), states: at + BATCH >= rows.length ? { [key]: fileState } : {}, limits: null });
    }
    onProgress?.({ source: 'deepseek-harness', done, total: files.length, bytes: summary.bytes });
  }
  return summary;
}

module.exports = { importDeepSeek };
