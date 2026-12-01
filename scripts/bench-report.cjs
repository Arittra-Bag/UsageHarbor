"use strict";
// Times ledger.report() and budget() on 500,000 rows over 180 days. Usage: node scripts/bench-report.cjs [rows]
const { mkdtempSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { openLedger } = require("../desktop/ledger.cjs");

const ROWS = Number(process.argv[2]) || 500000;
const DAYS = 180;
const now = new Date("2026-12-01T12:00:00.000Z");
const temp = mkdtempSync(join(tmpdir(), "harbor-bench-"));
const filename = join(temp, "usage.sqlite");

let seed = 42;
const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = list => list[Math.floor(random() * list.length)];
const SOURCES = [
  { source: "claude-code", client: "Claude Code", provider: "anthropic", models: ["claude-opus-4-5", "claude-sonnet-4-5", "claude-haiku-4-5"], weight: 0.5 },
  { source: "codex", client: "Codex", provider: "openai", models: ["gpt-5.1-codex", "gpt-5.1-codex-mini"], weight: 0.25 },
  { source: "opencode", client: "OpenCode", provider: "openrouter", models: ["anthropic/claude-sonnet-4.5", "openai/gpt-5.1", "z-ai/glm-4.6"], weight: 0.15 },
  { source: "relay", client: "Python (OpenAI SDK)", provider: "openai", models: ["gpt-5.1", "gpt-5-mini", "text-embedding-3-small"], weight: 0.1 },
];
const projects = Array.from({ length: 24 }, (_, i) => "project-" + i);
const pricer = row => ({ cost: row.input === null ? null : (row.input * 3 + row.output * 15) / 1e6, saved: (row.cached ?? 0) * 2.7 / 1e6 });

const ledger = openLedger(filename);
ledger.setPricer(pricer);
ledger.setCap("Python (OpenAI SDK)", 50);
// Sessions of 20 to 300 calls, a few seconds to a minute apart, mostly in working hours.
let made = 0;
let fillStarted = performance.now();
while (made < ROWS) {
  const kind = random() < 0.5 ? SOURCES[0] : random() < 0.5 ? SOURCES[1] : random() < 0.6 ? SOURCES[2] : SOURCES[3];
  const day = Math.floor(random() * DAYS);
  let at = now.getTime() - (day + 1) * 86400000 + (8 + random() * 14) * 3600000;
  const session = kind.source === "relay" ? null : "s" + made;
  const project = pick(projects);
  const model = pick(kind.models);
  const length = Math.min(ROWS - made, 20 + Math.floor(random() * 280));
  const rows = [];
  for (let i = 0; i < length; i++, made++) {
    at += 2000 + random() * 60000;
    const input = 2000 + Math.floor(random() * 150000);
    rows.push({ source: kind.source, extId: kind.source + ":" + made, at: new Date(at).toISOString(), provider: kind.provider,
      model, client: kind.client, project: kind.source === "relay" ? null : project, branch: "main", session,
      endpoint: kind.source === "relay" ? "/v1/responses" : kind.source, status: 200, milliseconds: 800,
      input, cached: Math.floor(input * random()), cacheWrite: 0, cacheWrite1h: 0, output: Math.floor(random() * 4000),
      reasoning: null, speed: null, geo: null, keyHint: null, knownCost: null });
  }
  ledger.insert(rows);
}
const fillMs = performance.now() - fillStarted;

function time(label, fn, runs = 5) {
  fn();
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    fn();
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  console.log(`${label.padEnd(28)} median ${samples[Math.floor(runs / 2)].toFixed(1)} ms  max ${samples.at(-1).toFixed(1)} ms`);
}

const timeZone = "America/New_York";
console.log(`${made} rows inserted in ${(fillMs / 1000).toFixed(1)} s`);
for (const days of [1, 7, 30, 90]) time(`report ${days} days`, () => ledger.report({ now, days, timeZone }));
// A new second each time, so the per-second cache never answers.
let tick = 0;
time("budget (uncached)", () => ledger.budget("Python (OpenAI SDK)", new Date(now.getTime() + 1000 * ++tick)));
let repriceStarted = performance.now();
ledger.reprice();
console.log(`reprice, prices unchanged ${(performance.now() - repriceStarted).toFixed(0)} ms`);
ledger.setPricer(row => { const price = pricer(row); return { ...price, cost: price.cost && price.cost * 1.1 }; });
repriceStarted = performance.now();
ledger.reprice();
console.log(`reprice, every cost changed ${(performance.now() - repriceStarted).toFixed(0)} ms`);
ledger.close();
if (process.env.KEEP) console.log(filename);
else rmSync(temp, { recursive: true, force: true });
