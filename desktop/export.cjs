"use strict";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const precise = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const money = value => (value > 0 && value < 0.01 ? precise : dollars).format(value || 0);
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

module.exports = { buildSummary, formatMarkdownSummary, formatJsonSummary };
