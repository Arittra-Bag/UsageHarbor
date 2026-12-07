'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { exists, collect, extraRoots, importFiles, iso, count, sessionProject, newSummary, seatHash } = require('./jsonl.cjs');

function claudeRoots(home, env) {
  const roots = [];
  for (const dir of String(env.CLAUDE_CONFIG_DIR || '').split(',')) {
    if (dir.trim()) roots.push(path.join(dir.trim(), 'projects'));
  }
  roots.push(path.join(home, '.claude', 'projects'), path.join(home, '.config', 'claude', 'projects'));
  return [...new Set(roots.map((root) => path.resolve(root)))];
}

// "type":"assistant" sits after the message in current lines, and "role":"assistant" opens the message.
// Checked on 218k real lines: every usage line matches one of them in its first 300 bytes.
// The organization marker is an attachment line. Checked on 140 real markers: all name their type in the first 300 bytes.
function wants(head) {
  return head.includes('"role":"assistant"') || head.includes('"type":"assistant"') || head.includes('"type":"credential_org"');
}

const VIA = new Map([['claude-vscode', 'vscode'], ['claude-desktop', 'desktop'], ['sdk-cli', 'sdk'], ['sdk-ts', 'sdk']]);

// Subagent transcripts are sidechain lines, kept in a subagents folder next to their session by current builds.
function agentOf(line, file) {
  return line.isSidechain === true || (typeof file === 'string' && file.split(/[\\/]/).includes('subagents')) ? 'subagent' : 'main';
}

// Reads the first non-empty cwd from the top of a session file without persisting full paths in state.
function readFirstCwd(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(16384);
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    if (!bytes) return null;
    for (const raw of buf.subarray(0, bytes).toString('utf8').split('\n')) {
      if (!raw.includes('"cwd"')) continue;
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed?.cwd === 'string' && parsed.cwd) return parsed.cwd;
      } catch { /* Ignore partial line at read boundary. */ }
    }
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  return null;
}

function toRow(line, file, rootCwd = null) {
  const message = line.message;
  const usage = message?.usage;
  if (line.type !== 'assistant' || !usage || typeof message.id !== 'string' || !message.id) return null;
  if (message.model === '<synthetic>') return null;
  const at = iso(line.timestamp);
  if (!at) throw new Error('timestamp');
  const fresh = count(usage.input_tokens);
  const read = count(usage.cache_read_input_tokens) ?? 0;
  const write = count(usage.cache_creation_input_tokens) ?? 0;
  return {
    source: 'claude-code',
    extId: message.id,
    at,
    provider: 'anthropic',
    model: typeof message.model === 'string' ? message.model : null,
    client: 'Claude Code',
    project: sessionProject(line.cwd, rootCwd),
    branch: typeof line.gitBranch === 'string' && line.gitBranch ? line.gitBranch : null,
    session: typeof line.sessionId === 'string' ? line.sessionId : null,
    endpoint: 'claude-code',
    status: 200,
    milliseconds: null,
    input: fresh === null ? null : fresh + read + write,
    cached: read,
    cacheWrite: write,
    cacheWrite1h: count(usage.cache_creation?.ephemeral_1h_input_tokens) ?? 0,
    output: count(usage.output_tokens),
    reasoning: count(usage.output_tokens_details?.thinking_tokens),
    speed: usage.speed === 'fast' ? 'fast' : null,
    geo: usage.inference_geo === 'us' ? 'us' : null,
    keyHint: null,
    knownCost: null,
    agent: agentOf(line, file),
    via: typeof line.entrypoint === 'string' && line.entrypoint ? VIA.get(line.entrypoint) ?? line.entrypoint : null,
  };
}

async function importClaude({ home, env, state, commit, onProgress, only, extra }) {
  const roots = [
    ...claudeRoots(home, env).filter(exists).map((dir) => ({ dir, account: null })),
    ...extraRoots(extra, 'claude-code', (base) => [path.join(base, 'projects')]),
  ];
  const summary = newSummary('claude-code', 'Claude Code', roots.map((root) => root.dir));
  summary.found = roots.length > 0;
  const accounts = collect(roots, ['.jsonl'], only);
  // Claude Code writes one line per content block, each with the same message id and usage.
  const seen = new Set();
  const fileRoots = new Map();
  const source = {
    id: 'claude-code',
    keyPrefix: 'claude',
    wants,
    newCtx: () => ({}),
    onLine(line, ctx, emit, file) {
      // A marker names the organization for the lines below it, until the next marker. ctx carries it across runs.
      if (line.type === 'attachment' && line.attachment?.type === 'credential_org') {
        // Hashed here, so the saved ctx never holds the raw id.
        ctx.org = seatHash(line.attachment.organizationUuid);
        return;
      }
      // The root comes from the top of the file on every run, so a resumed read names the same project as a full one.
      if (!fileRoots.has(file)) {
        const initial = readFirstCwd(file);
        if (initial) fileRoots.set(file, initial);
        else if (typeof line.cwd === 'string' && line.cwd) fileRoots.set(file, line.cwd);
      }
      const row = toRow(line, file, fileRoots.get(file) ?? null);
      if (row && !seen.has(row.extId)) {
        // Rows above the first marker carry no seat at all.
        if (ctx.org) row.seat = ctx.org;
        seen.add(row.extId);
        emit(row);
      }
    },
  };
  await importFiles({ source, files: [...accounts.keys()], state, commit, summary, onProgress, accounts });
  return summary;
}

module.exports = { importClaude, claudeRoots, toRow, wants };
