"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const css = readFileSync(join(__dirname, "..", "desktop", "app.css"), "utf8");
const [lightPart, darkPart] = css.split("@media (prefers-color-scheme: dark)");
const tokens = block => Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9A-Fa-f]{6})/g)].map(m => [m[1], m[2]]));
const light = tokens(lightPart.slice(lightPart.indexOf(":root")));
const themes = { light, dark: { ...light, ...tokens(darkPart.slice(0, darkPart.indexOf("}"))) } };
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const channel = c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const luminance = c => { const [r, g, b] = c.map(channel); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const mix = (a, b, p) => a.map((x, i) => Math.round(x * p + b[i] * (1 - p)));

test("text on the glass sidebar reaches 4.5:1 over a black or white desktop", () => {
  assert.match(css, /\.side \{ background: color-mix\(in srgb, var\(--well\) 80%, transparent\); \}/);
  for (const [name, t] of Object.entries(themes)) {
    for (const backdrop of [[0, 0, 0], [255, 255, 255]]) {
      const glass = mix(rgb(t.well), backdrop, 0.8);
      for (const fg of ["ink", "harbor"]) {
        const r = ratio(rgb(t[fg]), glass);
        assert.ok(r >= 4.5, `${name} ${fg} on glass over ${backdrop[0] ? "white" : "black"} is ${r.toFixed(2)}`);
      }
    }
  }
});

test("motion stays under 250 ms and stops under reduced motion", () => {
  const block = css.slice(css.lastIndexOf("/* Window chrome and motion."));
  for (const [, ms] of block.matchAll(/(\d+)ms/g)) assert.ok(Number(ms) < 250, `${ms}ms`);
  assert.match(block, /prefers-reduced-motion: reduce\) \{\s*\*, ::before, ::after, ::backdrop \{ animation: none !important; transition: none !important; \}/);
});
