"use strict";

const { money } = require("./money.cjs");
const pct = share => `${Math.round((share || 0) * 100)}%`;

function buildSummary(report = {}) {
  const totals = report.totals ?? {};
  const insights = report.insights ?? {};
  const pareto = insights.pareto ?? {};
  const tools = (report.tools ?? [])
    .filter(tool => (tool.cost ?? 0) > 0 || (tool.calls ?? 0) > 0)
    .map(tool => ({ id: tool.id, name: tool.name, cost: tool.cost ?? 0, calls: tool.calls ?? 0 }));
  const activeModels = (report.models ?? [])
    .filter(model => (model.cost ?? 0) > 0 || (model.unpriced ?? 0) > 0);
  const models = activeModels
    .slice(0, 15)
    .map(model => ({ name: model.name, cost: model.cost ?? 0, unpriced: model.unpriced ?? 0, share: model.share ?? 0, vital: Boolean(model.vital) }));

  // Aggregate limits only: source + window name + percent used. Never emails, org names, account labels or paths.
  const limits = {};
  for (const [source, limit] of Object.entries(report.limits ?? {})) {
    if (!limit || limit.kind === "none") continue;
    limits[source] = {
      kind: limit.kind,
      window: limit.name ?? null,
      usedPercent: typeof limit.usedPercent === "number" ? Math.round(limit.usedPercent) : null,
      windows: (limit.windows ?? []).map(w => ({
        name: w.name,
        usedPercent: typeof w.usedPercent === "number" ? Math.round(w.usedPercent) : null,
        unlimited: Boolean(w.unlimited),
      })),
    };
  }

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    rangeDays: report.range ?? 30,
    totals: {
      cost: totals.cost ?? 0,
      calls: totals.calls ?? 0,
      unpriced: totals.unpriced ?? 0,
      input: totals.input ?? 0,
      cached: totals.cached ?? 0,
      output: totals.output ?? 0,
      cacheRate: insights.cacheRate ?? null,
      cacheSaved: totals.saved ?? insights.cacheSaved ?? 0,
    },
    pareto: {
      projects: pareto.projects ? { topCount: pareto.projects.topCount, totalCount: pareto.projects.totalCount,
        topShare: pareto.projects.topShare, gini: pareto.projects.gini } : null,
      models: pareto.models ? { topCount: pareto.models.topCount, totalCount: Math.max(pareto.models.totalCount, activeModels.length),
        topShare: pareto.models.topShare, topNames: pareto.models.topNames, gini: pareto.models.gini } : null,
    },
    tools,
    models,
    limits,
  };
}

function formatJsonSummary(report) {
  return JSON.stringify(buildSummary(report), null, 2) + "\n";
}

function formatMarkdownSummary(report) {
  const data = buildSummary(report);
  const span = data.rangeDays === 1 ? "Today" : `Last ${data.rangeDays} days`;
  const unpricedNote = data.totals.unpriced > 0 ? ` (${data.totals.unpriced.toLocaleString("en-US")} unpriced)` : "";
  const lines = [
    `# Usage Harbor Summary (${span})`,
    "",
    `- **Total at API prices:** ${money(data.totals.cost)} across ${data.totals.calls.toLocaleString("en-US")} calls${unpricedNote}`,
  ];
  if (data.totals.cacheRate != null) {
    lines.push(`- **Prompt cache hit rate:** ${pct(data.totals.cacheRate)} (saved ${money(data.totals.cacheSaved)})`);
  }
  if (data.pareto.projects && data.pareto.projects.totalCount > 0) {
    lines.push(`- **Project concentration:** ${data.pareto.projects.topCount} of ${data.pareto.projects.totalCount} projects account for ${pct(data.pareto.projects.topShare)} of spend (Gini ${data.pareto.projects.gini.toFixed(2)})`);
  }
  if (data.pareto.models && data.pareto.models.topCount > 0 && data.pareto.models.totalCount > 0) {
    lines.push(`- **Model concentration:** ${data.pareto.models.topCount} of ${data.pareto.models.totalCount} models account for ${pct(data.pareto.models.topShare)} of spend`);
  }

  if (data.tools.length) {
    lines.push("", "## By tool", "", "| Tool | Calls | Cost |", "| --- | ---: | ---: |");
    for (const tool of data.tools) {
      lines.push(`| ${tool.name} | ${tool.calls.toLocaleString("en-US")} | ${money(tool.cost)} |`);
    }
  }

  if (data.models.length) {
    lines.push("", "## Top models", "", "| Model | Share | Cost |", "| --- | ---: | ---: |");
    for (const model of data.models) {
      const noPrice = model.unpriced > 0 && !(model.cost > 0);
      lines.push(`| ${model.name} | ${noPrice ? "-" : pct(model.share)} | ${noPrice ? "No price" : money(model.cost)} |`);
    }
  }

  const limitEntries = Object.entries(data.limits);
  if (limitEntries.length) {
    lines.push("", "## Plan limits", "");
    for (const [source, limit] of limitEntries) {
      const label = source[0].toUpperCase() + source.slice(1);
      if (limit.kind === "estimate") lines.push(`- **${label}:** Estimated`);
      else if (limit.usedPercent != null) lines.push(`- **${label} (${limit.window ?? "window"}):** ${limit.usedPercent}% used`);
    }
  }

  lines.push("");
  return lines.join("\n");
}

function lastWeek(now) {
  const end = new Date(now);
  end.setDate(end.getDate() - (end.getDay() || 7));
  const start = new Date(end);
  start.setDate(start.getDate() - 6);
  return { start, end };
}

function weeklyDigestFilename(now = new Date(), html = false) {
  const { end } = lastWeek(now);
  const date = new Date(Date.UTC(end.getFullYear(), end.getMonth(), end.getDate()));
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  const year = date.getUTCFullYear();
  const week = Math.ceil(((date - new Date(Date.UTC(year, 0, 1))) / 86400000 + 1) / 7);
  return `usage-harbor-weekly-digest-${year}-W${String(week).padStart(2, "0")}.${html ? "html" : "md"}`;
}

// shortcut: raw output omits the subtotal caveat, use the finalizer for every file export.
function weeklyDigest(db, { now = new Date(), html = false } = {}) {
  const query = require("./query.cjs");
  const day = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const { start, end } = lastWeek(now);
  const since = day(start), until = day(end);
  const rows = query.daily(db, { since, until });
  const total = { input: 0, cached: 0, output: 0, cost: 0, unpriced: 0 };
  for (const row of rows) {
    for (const field of ["input", "cached", "output", "unpriced"]) {
      const value = total[field] + row[field];
      if (!Number.isSafeInteger(value)) throw new Error("Digest count exceeds the safe integer range.");
      total[field] = value;
    }
    total.cost += row.cost ?? 0;
    if (!Number.isFinite(total.cost)) throw new Error("Digest cost exceeds the finite range.");
  }
  const lines = [`Usage Harbor weekly digest (${since} to ${until})`, `Input tokens: ${total.input}`,
    `Cached tokens: ${total.cached}`, `Output tokens: ${total.output}`,
    `Priced cost at API rates (USD): ${money(total.cost)}`, `Unpriced calls: ${total.unpriced}`];
  if (html) {
    const items = lines.slice(1).map(line => `<li>${line}</li>`).join("");
    return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>${lines[0]}</title></head><body><h1>${lines[0]}</h1><ul>${items}</ul></body></html>\n`;
  }
  const items = lines.slice(1).map(line => `- ${line}`).join("\n");
  return `# ${lines[0]}\n\n${items}\n`;
}

function finalizeWeeklyDigest(text, { html = false } = {}) {
  const note = "Token counts are known subtotals and may omit unreported counts.";
  if (!html) return `${text}\n${note}\n`;
  const closing = "</body></html>\n";
  if (!text.startsWith('<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>')
      || !text.includes("</title></head><body><h1>") || !text.includes("</h1><ul>")
      || !text.endsWith(`</ul>${closing}`)) throw new Error("Invalid digest HTML.");
  return `${text.slice(0, -closing.length)}<p>${note}</p>${closing}`;
}

module.exports = { buildSummary, formatMarkdownSummary, formatJsonSummary, weeklyDigest, finalizeWeeklyDigest, weeklyDigestFilename };
