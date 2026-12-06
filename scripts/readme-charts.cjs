'use strict';

// Draws the README "In numbers" charts from GitHub's own figures.
// Usage: node scripts/readme-charts.cjs <output folder>
// Writes traffic-light.svg, traffic-dark.svg, downloads-light.svg, downloads-dark.svg and history.json.
// TRAFFIC_TOKEN (Administration read) refreshes the visitor history. GITHUB_TOKEN only raises the rate limit.
const fs = require('node:fs');
const path = require('node:path');

const REPO = 'Arittra-Bag/UsageHarbor';
const INSTALLER = /\.(dmg|exe|deb)$/i;
const DAY = 86400000;
const KEEP_DAYS = 30;
const NEWEST_RELEASES = 10;

// Read off the hand-drawn chart of 2 December 2026, so the first run loses nothing GitHub has since dropped.
const SEED = {
  views: Object.fromEntries([...Array(14)].map((_, i) => [isoDay(Date.UTC(2026, 10, 18) + i * DAY), { count: 0, uniques: 0 }])),
  uniques: { count: 6, from: '2026-11-18', to: '2026-12-01' },
};
Object.assign(SEED.views, {
  '2026-11-29': { count: 104, uniques: 1 },
  '2026-11-30': { count: 20, uniques: 5 },
  '2026-12-01': { count: 84, uniques: 3 },
});

const THEMES = {
  light: { bg: '#ffffff', ink: '#2e2e2e', soft: '#5c5c5c', grid: '#e2e2e2', accent: '#f2551c' },
  dark: { bg: '#0d1117', ink: '#e2e2e2', soft: '#a8adb4', grid: '#2b3036', accent: '#f2551c' },
};

// Caveat (SIL OFL 1.1, scripts/fonts/OFL.txt) from github.com/google/fonts at 4662aa00aa3cbe69de11428b65ead922c2ab9683,
// cut to static 400 and 700 weights and printable ASCII, because GitHub shows README SVGs as images with no outside fonts.
const fonts = () => ['Regular', 'Bold'].map((name, i) => `@font-face{font-family:'Caveat UH';font-weight:${i ? 700 : 400};`
  + `src:url(data:font/woff2;base64,${fs.readFileSync(path.join(__dirname, 'fonts', `Caveat-${name}.woff2`)).toString('base64')}) format('woff2')}`).join('');

function isoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayMonth = iso => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;

function dateRange(from, to) {
  if (from === to) return `${dayMonth(to)} ${to.slice(0, 4)}`;
  const start = from.slice(0, 4) === to.slice(0, 4) ? dayMonth(from) : `${dayMonth(from)} ${from.slice(0, 4)}`;
  return `${start} to ${dayMonth(to)} ${to.slice(0, 4)}`;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// GitHub reports the last 14 days, today included. A day it leaves out had no views.
function mergeViews(history, response, now) {
  const views = { ...history.views };
  const today = Date.parse(isoDay(now));
  for (let i = 13; i >= 0; i--) views[isoDay(today - i * DAY)] = { count: 0, uniques: 0 };
  for (const day of response.views ?? []) views[day.timestamp.slice(0, 10)] = { count: day.count, uniques: day.uniques };
  const sorted = Object.fromEntries(Object.keys(views).sort().map(key => [key, views[key]]));
  return { views: sorted, uniques: { count: response.uniques, from: isoDay(today - 13 * DAY), to: isoDay(today) } };
}

async function updateTraffic(history, token, fetchJson, now) {
  if (!token) return { history, warning: 'TRAFFIC_TOKEN is not set, so visitors are drawn from the stored history.' };
  try {
    return { history: mergeViews(history, await fetchJson(`https://api.github.com/repos/${REPO}/traffic/views?per=day`, token), now) };
  } catch (error) {
    return { history, warning: `Visitors were not updated (${error.message}), so they are drawn from the stored history.` };
  }
}

const installers = release => release.assets.filter(asset => INSTALLER.test(asset.name)).reduce((sum, asset) => sum + asset.download_count, 0);

async function fetchReleases(token, fetchJson) {
  const releases = [];
  for (let page = 1; ; page++) {
    const batch = await fetchJson(`https://api.github.com/repos/${REPO}/releases?per_page=100&page=${page}`, token);
    releases.push(...batch);
    if (batch.length < 100) break;
  }
  return releases.filter(release => !release.draft)
    .sort((a, b) => a.published_at.localeCompare(b.published_at))
    .map(release => ({ tag: release.tag_name, published: release.published_at.slice(0, 10), downloads: installers(release) }));
}

async function fetchJson(url, token) {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'usage-harbor-readme-charts' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${new URL(url).pathname}`);
  return response.json();
}

// Seeded from the chart data, so the same figures always give the same wobble.
function random(text) {
  let seed = 2166136261;
  for (let i = 0; i < text.length; i++) seed = Math.imul(seed ^ text.charCodeAt(i), 16777619);
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const r1 = n => Math.round(n * 10) / 10;
const esc = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// One pen line drawn twice, each pass a slightly bowed curve with wobbly ends.
function roughLine(rand, x1, y1, x2, y2, wobble = 1.5, passes = 2) {
  const bow = Math.min(3, Math.hypot(x2 - x1, y2 - y1) / 60);
  const j = n => (rand() * 2 - 1) * n;
  let d = '';
  for (let pass = 0; pass < passes; pass++) {
    const mx = (x1 + x2) / 2 + j(bow), my = (y1 + y2) / 2 + j(bow);
    d += `M${r1(x1 + j(wobble))} ${r1(y1 + j(wobble))}Q${r1(mx)} ${r1(my)} ${r1(x2 + j(wobble))} ${r1(y2 + j(wobble))}`;
  }
  return d;
}

function niceStep(max) {
  const raw = Math.max(max, 1) / 4;
  for (let power = 1; ; power *= 10) {
    for (const m of [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5]) if (m * power >= raw && Number.isInteger(m * power)) return m * power;
  }
}

// bars: [{ label, sub, value }] in drawing order, the last one in the accent colour. A null value is a day with no data.
function drawChart({ title, subtitle, headline, second, footnote, bars, theme, alt }) {
  const c = THEMES[theme];
  const rand = random(JSON.stringify({ title, bars }));
  const left = 150, right = 1560, top = 250, base = 762;
  const step = niceStep(Math.max(...bars.map(bar => bar.value ?? 0)));
  const scale = (base - top) / (step * 4);
  const slot = (right - left) / bars.length;
  const width = Math.min(96, slot * 0.62);
  const size = bars.length > 16 ? 22 : 28;
  const out = [];
  const line = (d, color, w = 2) => out.push(`<path d="${d}" stroke="${color}" stroke-width="${w}" fill="none" stroke-linecap="round"/>`);
  const text = (x, y, s, value, color, extra = '') => out.push(`<text x="${r1(x)}" y="${r1(y)}" font-size="${s}" fill="${color}"${extra}>${esc(value)}</text>`);

  text(95, 100, 66, title, c.ink, ' font-weight="700"');
  line(roughLine(rand, 90, 126, 125 + title.length * 66 * 0.35, 123, 1), c.accent, 4);
  text(95, 172, 34, subtitle, c.soft);
  text(1565, 98, 44, headline, c.accent, ' font-weight="700" text-anchor="end"');
  if (second) text(1565, 146, 30, second, c.ink, ' text-anchor="end"');

  for (let i = 0; i <= 4; i++) {
    const y = base - i * step * scale;
    if (i) line(roughLine(rand, left + 20, y, right - 20, y, 1), c.grid, 1.5);
    line(roughLine(rand, left - 8, y, left + 4, y, 0.5), c.ink, 2);
    text(132, y + 8, 26, i * step, c.soft, ' text-anchor="end"');
  }
  line(roughLine(rand, left, base + 4, left, top - 30, 1), c.ink, 2.5);
  line(roughLine(rand, left - 4, base, right, base, 1), c.ink, 2.5);

  bars.forEach((bar, i) => {
    const cx = left + slot * (i + 0.5);
    const color = i === bars.length - 1 ? c.accent : c.ink;
    if (bar.value != null) {
      // A small count still gets a box tall enough to see, its number says how small.
      const h = bar.value ? Math.max(bar.value * scale, 10) : 0;
      const x = cx - width / 2, y = base - h;
      if (h) {
        let hatch = '';
        for (let o = -h; o < width; o += 10) hatch += roughLine(rand, x + o, base, x + o + h, y, 0.8, 1);
        out.push(`<clipPath id="bar${i}"><rect x="${r1(x)}" y="${r1(y)}" width="${r1(width)}" height="${r1(h)}"/></clipPath>`);
        out.push(`<path clip-path="url(#bar${i})" d="${hatch}" stroke="${color}" stroke-width="1.4" fill="none" opacity="0.85"/>`);
        line(roughLine(rand, x, base, x, y) + roughLine(rand, x + width, base, x + width, y) + roughLine(rand, x - 4, y, x + width + 4, y), color, 2.2);
      } else {
        line(roughLine(rand, x - 4, base - 2, x + width + 4, base - 2, 1), color, 2.2);
      }
      text(cx, y - 14, size + 2, bar.value, color, ' font-weight="700" text-anchor="middle"');
    }
    if (bar.label) {
      text(cx, base + 44, size, bar.label, c.soft, ' text-anchor="middle"');
      if (bar.sub) text(cx, base + 76, size - 4, bar.sub, c.soft, ' text-anchor="middle"');
    }
  });
  text(1565, 880, 24, footnote, c.soft, ' text-anchor="end"');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900" role="img" aria-labelledby="title desc">\n`
    + `<title id="title">${esc(alt.title)}</title>\n<desc id="desc">${esc(alt.desc)}</desc>\n`
    + `<style>${fonts()}text{font-family:'Caveat UH',cursive}</style>\n`
    + `<rect width="1600" height="900" fill="${c.bg}"/>\n${out.join('\n')}\n</svg>\n`;
}

function drawTraffic(history, now, theme) {
  const days = Object.keys(history.views).sort();
  // Today is still running, so the chart stops at the last full UTC day.
  const end = days.filter(day => day < isoDay(now)).pop();
  if (!end) throw new Error('The visitor history has no full day yet');
  const start = [days[0], isoDay(Date.parse(end) - (KEEP_DAYS - 1) * DAY)].sort().pop();
  const bars = [];
  for (let ms = Date.parse(start); ms <= Date.parse(end); ms += DAY) {
    const day = isoDay(ms);
    bars.push({ day, value: history.views[day]?.count ?? null });
  }
  // Up to 15 labels counted back from the newest day, each naming its month when the month changes.
  const every = Math.ceil(bars.length / 15);
  let month = '';
  bars.forEach((bar, i) => {
    if ((bars.length - 1 - i) % every) return;
    const [day, name] = dayMonth(bar.day).split(' ');
    bar.label = name === month ? day : `${day} ${name}`;
    month = name;
  });
  const total = bars.reduce((sum, bar) => sum + (bar.value ?? 0), 0);
  const known = bars.filter(bar => bar.value != null);
  const range = dateRange(start, end);
  const headline = `${plural(total, 'view')} in ${plural(bars.length, 'day')}`;
  const u = history.uniques;
  const second = u ? `${plural(u.count, 'unique visitor')}, ${dateRange(u.from, u.to)}` : '';
  const desc = `${headline}, ${range}. ${known.map(bar => `${dayMonth(bar.day)}: ${bar.value}`).join(', ')}.`
    + (bars.length > known.length ? ` No data for ${plural(bars.length - known.length, 'day')}.` : '') + (second ? ` ${second}.` : '');
  return drawChart({
    title: 'Visitors per day', subtitle: `GitHub data, ${range}`, headline, second, bars, theme,
    footnote: 'views per full UTC day, unique visitors as GitHub counts them over its 14 days',
    alt: { title: `Repository visitors per day, ${range}`, desc },
  });
}

function drawDownloads(releases, now, theme) {
  if (!releases.length) throw new Error('No published releases');
  const shown = releases.slice(-NEWEST_RELEASES);
  const earlier = releases.slice(0, -NEWEST_RELEASES);
  const bars = shown.map(release => {
    const [label, ...rest] = release.tag.split('-');
    return { label, sub: rest.join('-'), value: release.downloads };
  });
  if (earlier.length) bars.unshift({ label: 'earlier', sub: plural(earlier.length, 'release'), value: earlier.reduce((sum, release) => sum + release.downloads, 0) });
  const total = releases.reduce((sum, release) => sum + release.downloads, 0);
  const range = dateRange(releases[0].published, isoDay(now));
  const footnote = '.dmg, .exe and .deb, versioned and versionless copies, per release'
    + (earlier.length ? `, older than the newest ${NEWEST_RELEASES} in one bar` : '');
  return drawChart({
    title: 'Installer downloads per release', subtitle: `GitHub data, ${range}`, headline: `${total} in all`, bars, theme, footnote,
    alt: {
      title: `Installer downloads per release, ${total} in all, ${range}`,
      desc: `${releases.map(release => `${release.tag}: ${release.downloads}`).join(', ')}. ${total} in all.`,
    },
  });
}

async function run(outDir, { env = process.env, now = Date.now(), fetcher = fetchJson, log = console } = {}) {
  const historyFile = path.join(outDir, 'history.json');
  // A broken history file stops the run rather than being replaced, so stored days are never lost.
  const stored = fs.existsSync(historyFile) ? JSON.parse(fs.readFileSync(historyFile, 'utf8')) : SEED;
  const { history, warning } = await updateTraffic(stored, env.TRAFFIC_TOKEN, fetcher, now);
  if (warning) log.warn(`Warning: ${warning}`);
  const releases = await fetchReleases(env.GITHUB_TOKEN, fetcher);
  fs.mkdirSync(outDir, { recursive: true });
  for (const theme of Object.keys(THEMES)) {
    fs.writeFileSync(path.join(outDir, `traffic-${theme}.svg`), drawTraffic(history, now, theme));
    fs.writeFileSync(path.join(outDir, `downloads-${theme}.svg`), drawDownloads(releases, now, theme));
  }
  // One day per line keeps the daily change readable in a diff.
  const days = Object.entries(history.views).map(([day, value]) => `    ${JSON.stringify(day)}: ${JSON.stringify(value)}`);
  fs.writeFileSync(historyFile, `{\n  "views": {\n${days.join(',\n')}\n  },\n  "uniques": ${JSON.stringify(history.uniques)}\n}\n`);
  return { history, releases, warning };
}

if (require.main === module) {
  if (!process.argv[2]) {
    console.error('Usage: node scripts/readme-charts.cjs <output folder>');
    process.exit(1);
  }
  run(path.resolve(process.argv[2])).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { SEED, mergeViews, updateTraffic, fetchReleases, installers, drawTraffic, drawDownloads, dateRange, run };
