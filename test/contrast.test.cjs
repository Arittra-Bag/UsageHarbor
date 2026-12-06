"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

// Reads the light :root block and the dark one inside prefers-color-scheme, as design.md Appendix A does.
// Windows runners check the file out with CRLF line endings, which would hide the blank lines between blocks.
const css = readFileSync(join(__dirname, "..", "desktop", "app.css"), "utf8").replace(/\r\n/g, "\n");
const [lightPart, darkPart] = css.split("@media (prefers-color-scheme: dark)");
const tokens = block => Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9A-Fa-f]{6})/g)].map(m => [m[1], m[2]]));
const light = tokens(lightPart.slice(lightPart.indexOf(":root")));
const themes = { light, dark: { ...light, ...tokens(darkPart.slice(0, darkPart.indexOf("}"))) } };

const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const channel = c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const luminance = c => { const [r, g, b] = c.map(channel); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
// color-mix(in srgb, a p%, b), as the stylesheet uses it.
const mix = (a, b, p) => a.map((x, i) => Math.round(x * p + b[i] * (1 - p)));

const text = [
  ["ink", "paper"], ["ink", "surface"], ["ink", "well"], ["ink", "pale"], ["ink", "clay-pale"], ["ink", "raised"],
  ["muted", "paper"], ["muted", "surface"], ["muted", "well"], ["muted", "pale"],
  ["harbor", "surface"], ["harbor", "paper"], ["harbor", "pale"], ["on-harbor", "harbor"],
  ["clay", "surface"], ["clay", "paper"], ["clay", "clay-pale"], ["amber", "surface"],
];
const parts = [
  ["line-strong", "surface"], ["line-strong", "paper"], ["line-strong", "well"], ["line-strong", "raised"],
  ["harbor", "track"], ["amber", "track"], ["clay", "track"], ["harbor", "well"], ["sub", "surface"],
  ...["cc", "cx", "oc", "api", "gm", "cp", "cl", "qw"].map(tool => [tool, "surface"]),
];
// The Suggestions tab sets code on well and row headings in ink on the card, both pairs above. A new colour there needs a pair.
test("the Suggestions styles add no unchecked colour pair", () => {
  const start = css.indexOf("/* Suggestions */");
  const block = css.slice(start, css.indexOf("\n\n", start));
  assert.deepEqual([...block.matchAll(/(?:color|background):\s*var\(--([a-z-]+)\)/g)].map(m => m[1]), ["well", "ink"]);
  for (const [fg, bg] of [["ink", "well"], ["ink", "surface"]]) assert.ok(text.some(pair => pair[0] === fg && pair[1] === bg), `${fg} on ${bg}`);
});

// Chart colours design.md names as too close in lightness, which must differ by 1.3:1.
const apart = { light: [["api", "cp"]], dark: [["cx", "api"], ["cp", "cl"], ["cc", "api"], ["cc", "cp"], ["oc", "gm"]] };

for (const [name, t] of Object.entries(themes)) {
  const c = key => { assert.ok(t[key], `${name} --${key} is missing`); return rgb(t[key]); };
  test(`${name}: text reaches 4.5:1`, () => {
    for (const [fg, bg] of text) assert.ok(ratio(c(fg), c(bg)) >= 4.5, `${fg} on ${bg} is ${ratio(c(fg), c(bg)).toFixed(2)}`);
    const pill = mix(c("harbor"), c("well"), name === "light" ? 0.22 : 0.2);
    assert.ok(ratio(c("harbor"), pill) >= 4.5, "harbor on the current nav pill");
  });
  test(`${name}: UI parts reach 3:1`, () => {
    for (const [fg, bg] of parts) assert.ok(ratio(c(fg), c(bg)) >= 3, `${fg} on ${bg} is ${ratio(c(fg), c(bg)).toFixed(2)}`);
    const minor = mix(c("muted"), c("track"), 0.8);
    assert.ok(ratio(minor, c("track")) >= 3, `minor meter on track is ${ratio(minor, c("track")).toFixed(2)}`);
    assert.ok(ratio(c("track"), c("surface")) >= 1.3, "a low meter still shows its track on the card");
  });
  test(`${name}: neighbouring chart colours differ in lightness`, () => {
    for (const [a, b] of apart[name]) assert.ok(ratio(c(a), c(b)) >= 1.3, `${a} vs ${b} is ${ratio(c(a), c(b)).toFixed(2)}`);
  });
}
