"use strict";
// The README charts are redrawn by a daily job, so drawing must be stable and the visitor history must never lose days.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const charts = require("../scripts/readme-charts.cjs");

const NOW = Date.parse("2026-12-14T03:17:00Z");
const asset = (name, download_count) => ({ name, download_count });
const RELEASES = [
  { tag_name: "v2.0.0", draft: false, published_at: "2026-12-02T09:44:49Z",
    assets: [asset("UsageHarbor-2.0.0-macOS-arm64.dmg", 5), asset("UsageHarbor-2.0.0-Windows-x64.exe", 4), asset("SHA256SUMS.txt", 40)] },
  { tag_name: "v2.1.0", draft: false, published_at: "2026-12-02T23:58:53Z",
    assets: [asset("UsageHarbor-2.1.0-Ubuntu-amd64.deb", 2), asset("UsageHarbor-Ubuntu-amd64.deb", 3), asset("SHA256SUMS.txt", 9)] },
  { tag_name: "v9.9.9", draft: true, published_at: null, assets: [asset("UsageHarbor-9.9.9-macOS-arm64.dmg", 99)] },
];
const VIEWS = { count: 50, uniques: 4, views: [
  { timestamp: "2026-12-01T00:00:00Z", count: 30, uniques: 2 },
  { timestamp: "2026-12-13T00:00:00Z", count: 20, uniques: 3 },
] };

function fetcher(url) {
  if (url.includes("/traffic/views")) return Promise.resolve(VIEWS);
  if (url.includes("/releases?")) return Promise.resolve(url.includes("page=1") ? RELEASES : []);
  return Promise.reject(new Error(`unexpected ${url}`));
}

async function draw(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "readme-charts-"));
  const warnings = [];
  await charts.run(dir, { env, now: NOW, fetcher, log: { warn: message => warnings.push(message) } });
  const files = Object.fromEntries(fs.readdirSync(dir).sort().map(name => [name, fs.readFileSync(path.join(dir, name), "utf8")]));
  fs.rmSync(dir, { recursive: true, force: true });
  return { files, warnings };
}

test("the same figures draw the same files twice", async () => {
  const first = await draw({ TRAFFIC_TOKEN: "test" });
  const second = await draw({ TRAFFIC_TOKEN: "test" });
  assert.deepEqual(Object.keys(first.files), ["downloads-dark.svg", "downloads-light.svg", "history.json", "traffic-dark.svg", "traffic-light.svg"]);
  assert.deepEqual(first.files, second.files);
  assert.deepEqual(first.warnings, []);
});

test("each SVG is whole, small and names its totals and dates for screen readers", async () => {
  const { files } = await draw({ TRAFFIC_TOKEN: "test" });
  for (const [name, svg] of Object.entries(files).filter(([name]) => name.endsWith(".svg"))) {
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"[^>]*>/, name);
    assert.ok(svg.trimEnd().endsWith("</svg>"), name);
    assert.equal(svg.match(/<svg\b/g).length, 1, name);
    assert.ok(Buffer.byteLength(svg) < 150 * 1024, `${name} is ${Buffer.byteLength(svg)} bytes`);
    assert.match(svg, /@font-face\{font-family:'Caveat UH';font-weight:700;src:url\(data:font\/woff2;base64,/, name);
  }
  // Installers only, drafts skipped, the checksum file never counted.
  assert.match(files["downloads-light.svg"], /<title id="title">Installer downloads per release, 14 in all, 2 Dec to 14 Dec 2026<\/title>/);
  assert.match(files["downloads-light.svg"], /<desc id="desc">v2\.0\.0: 9, v2\.1\.0: 5\. 14 in all\.<\/desc>/);
  // Seeded 18 Nov to 1 Dec, then GitHub's 14 days to 14 Dec. Today is still running, so the chart ends on 13 Dec.
  assert.match(files["traffic-dark.svg"], /<title id="title">Repository visitors per day, 18 Nov to 13 Dec 2026<\/title>/);
  assert.match(files["traffic-dark.svg"], /<desc id="desc">174 views in 26 days, 18 Nov to 13 Dec 2026\. .*29 Nov: 104, 30 Nov: 20, 1 Dec: 30, .*13 Dec: 20\. 4 unique visitors, 1 Dec to 14 Dec 2026\.<\/desc>/);
});

test("a fetch keeps older days and wins for the days it covers", () => {
  const merged = charts.mergeViews(charts.SEED, VIEWS, NOW);
  assert.deepEqual(merged.views["2026-11-18"], { count: 0, uniques: 0 });
  assert.deepEqual(merged.views["2026-11-29"], { count: 104, uniques: 1 });
  assert.deepEqual(merged.views["2026-11-30"], { count: 20, uniques: 5 });
  assert.deepEqual(merged.views["2026-12-01"], { count: 30, uniques: 2 });
  // 2 Dec is in GitHub's window but not in its answer, so it had no views.
  assert.deepEqual(merged.views["2026-12-02"], { count: 0, uniques: 0 });
  assert.deepEqual(merged.views["2026-12-14"], { count: 0, uniques: 0 });
  assert.deepEqual(merged.uniques, { count: 4, from: "2026-12-01", to: "2026-12-14" });
  assert.deepEqual(Object.keys(merged.views), Object.keys(merged.views).sort());
});

test("without a token, or when GitHub refuses, the stored history is kept and drawn", async () => {
  const none = await charts.updateTraffic(charts.SEED, undefined, () => assert.fail("no call without a token"), NOW);
  assert.equal(none.history, charts.SEED);
  assert.match(none.warning, /TRAFFIC_TOKEN is not set/);
  const refused = await charts.updateTraffic(charts.SEED, "test", () => Promise.reject(new Error("GitHub answered 403")), NOW);
  assert.equal(refused.history, charts.SEED);
  assert.match(refused.warning, /403/);

  const { files, warnings } = await draw({});
  assert.equal(warnings.length, 1);
  assert.match(files["traffic-light.svg"], /<desc id="desc">208 views in 14 days, 18 Nov to 1 Dec 2026\..* 6 unique visitors, 18 Nov to 1 Dec 2026\.<\/desc>/);
  assert.deepEqual(JSON.parse(files["history.json"]), charts.SEED);
});

test("many releases keep the newest ten bars and fold the rest into one", () => {
  const releases = Array.from({ length: 13 }, (_, i) => ({ tag: `v1.${i}.0`, published: "2026-11-29", downloads: i + 1 }));
  const svg = charts.drawDownloads(releases, NOW, "light");
  assert.match(svg, />earlier</);
  assert.match(svg, />3 releases</);
  assert.match(svg, />91 in all</);
  assert.ok(!svg.includes(">v1.2.0<") && svg.includes(">v1.3.0<"));
});

test("date ranges are written in UTC days", () => {
  assert.equal(charts.dateRange("2026-11-29", "2026-12-07"), "29 Nov to 7 Dec 2026");
  assert.equal(charts.dateRange("2026-12-29", "2027-01-03"), "29 Dec 2026 to 3 Jan 2027");
});
