"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const dir = path.join(__dirname, "../desktop/icons");
const files = fs.readdirSync(dir).filter(name => name.endsWith(".svg"));
const notice = fs.readFileSync(path.join(dir, "NOTICE.md"), "utf8");
// The owner chose the official Claude logo, which must keep its own colour.
const OFFICIAL_COLOUR = new Set(["claude-code.svg", "maker-anthropic.svg"]);

test("icon set is present and named by source id or maker", () => {
  assert.ok(files.length > 0);
  for (const name of files) assert.match(name, /^(maker-)?[a-z0-9]+(-[a-z0-9]+)*\.svg$/);
});

for (const name of files) {
  test(`${name} is a small, well formed 24 by 24 SVG with a notice`, () => {
    const svg = fs.readFileSync(path.join(dir, name), "utf8").trim();
    assert.ok(Buffer.byteLength(svg) < 2048, "under 2 KB");
    assert.match(svg, /^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(svg, /^<svg [^>]*viewBox="0 0 24 24"/);
    assert.doesNotMatch(svg, /<script|on[a-z]+=|href=/i, "no scripts, handlers or external references");
    // Minimal well-formedness check: every opened tag closes in order.
    const stack = [];
    for (const [, close, tag, , selfClose] of svg.matchAll(/<(\/?)([a-zA-Z]+)((?:\s+[a-zA-Z:-]+="[^"]*")*)\s*(\/?)>/g)) {
      if (close) assert.equal(stack.pop(), tag);
      else if (!selfClose) stack.push(tag);
    }
    assert.deepEqual(stack, []);
    assert.equal(svg.replace(/<[^>]*>|[^<>]+/g, ""), "", "only tags and text");
    if (OFFICIAL_COLOUR.has(name)) assert.match(svg, /fill="#D97757"/);
    else {
      assert.match(svg, /^<svg [^>]*fill="currentColor"/);
      assert.doesNotMatch(svg.replace(/fill="currentColor"/g, ""), /fill="(?!none")/, "no fixed colours");
    }
    assert.match(notice, new RegExp(`^\\| ${name.replace(".", "\\.")} \\| .+ \\| .+ \\| .+ (is a trademark|are trademarks) .+ Used only to identify the tool\\. \\|$`, "m"));
  });
}
