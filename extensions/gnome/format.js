// SPDX-License-Identifier: MIT
export function parseLimits(text) {
  const rows = JSON.parse(text);
  if (!Array.isArray(rows) || rows.some(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return true;
    if (['provider', 'account', 'window'].some(key => typeof row[key] !== 'string' || !row[key])) return true;
    if (typeof row.unlimited !== 'boolean' || typeof row.usedSince !== 'boolean') return true;
    if (row.usedPercent !== null && (typeof row.usedPercent !== 'number' || !Number.isFinite(row.usedPercent) || row.usedPercent < 0)) return true;
    if (row.resetsAt !== null && (typeof row.resetsAt !== 'string' || !Number.isFinite(Date.parse(row.resetsAt)))) return true;
    return !['actual', 'estimate'].includes(row.kind);
  })) throw new Error('Invalid limits');
  return rows;
}

export function formatLimits(rows, now = Date.now()) {
  if (!rows.length) return { panel: 'Usage: unavailable', lines: ['No limit readings available'] };
  let tightest = null;
  let uncertain = false;
  let estimated = false;
  const lines = rows.map(row => {
    const stale = row.usedSince === true || (row.resetsAt && (!Number.isFinite(Date.parse(row.resetsAt)) || Date.parse(row.resetsAt) <= now));
    const percent = typeof row.usedPercent === 'number' && Number.isFinite(row.usedPercent) && row.usedPercent >= 0 ? row.usedPercent : null;
    let value;
    if (row.unlimited === true) value = 'unlimited';
    else if (percent !== null) value = `${percent}% used`;
    else value = 'unavailable';
    if (stale || (percent === null && row.unlimited !== true)) uncertain = true;
    if (!stale && row.unlimited !== true && percent !== null && (tightest === null || percent > tightest)) {
      tightest = percent;
      estimated = row.kind === 'estimate';
    }
    const label = [row.provider, row.account, row.window].filter(item => typeof item === 'string' && item).join(' / ') || 'Limit';
    return `${label}: ${value}${stale ? ' (stale)' : ''}${row.kind === 'estimate' ? ' (estimate)' : ''}`;
  });
  let panel;
  if (tightest === null) panel = uncertain ? 'Usage: unavailable' : 'Usage: unlimited';
  else panel = `Usage: ${tightest}%${estimated ? ' · estimate' : ''}${uncertain ? ' · incomplete' : ''}`;
  return { panel, lines };
}
