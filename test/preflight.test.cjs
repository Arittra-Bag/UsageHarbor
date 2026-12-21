"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { preflight } = require("../desktop/preflight.cjs");

const estimate = high => ({ status: "estimated", low: 0, middle: high / 2, high, reason: null });
const relay = values => ({ kind: "relay", client: "codex", cap: 10, spent: 4, unpriced: 0, ...values });
const plan = values => ({ kind: "plan", source: "claude", name: "5 hour", percent: 40, resetsAt: "2026-12-21T15:00:00.000Z", fresh: true, ...values });

test("a run under what is left of the cap fits, judged by the high end", () => {
  assert.deepEqual(preflight(estimate(5), relay()),
    { answer: "fits", reasons: ["The high estimate of $5.00 is within the $6.00 left of the $10.00 daily cap for codex."] });
  assert.equal(preflight({ ...estimate(7), middle: 1 }, relay()).answer, "may not fit");
});

test("a run of exactly what is left fits, without float errors", () => {
  assert.equal(preflight(estimate(6), relay()).answer, "fits");
  assert.equal(preflight(estimate(0.2), relay({ cap: 0.3, spent: 0.1 })).answer, "fits");
  assert.equal(preflight(estimate(6.0001), relay()).answer, "may not fit");
});

test("a run over what is left may not fit, with or without unpriced calls", () => {
  const over = { answer: "may not fit", reasons: ["The high estimate of $7.00 is more than the $6.00 left of the $10.00 daily cap for codex."] };
  assert.deepEqual(preflight(estimate(7), relay()), over);
  assert.deepEqual(preflight(estimate(7), relay({ unpriced: 2 })), over);
});

test("an app at or over its cap may not fit, even for a free run", () => {
  for (const spent of [10, 12]) assert.equal(preflight(estimate(0), relay({ spent })).answer, "may not fit");
  assert.deepEqual(preflight(estimate(1), relay({ spent: 12 })).reasons,
    ["codex has already spent $12.00 of its $10.00 daily cap in the last 24 hours."]);
});

test("no cap set is unknown", () => {
  assert.deepEqual(preflight(estimate(1), relay({ cap: null })), { answer: "unknown", reasons: ["codex has no daily cap set."] });
});

test("calls without a price make a run inside the cap unknown", () => {
  for (const [unpriced, words] of [[1, "1 call in the last 24 hours has no price"], [3, "3 calls in the last 24 hours have no price"]]) {
    const result = preflight(estimate(1), relay({ unpriced }));
    assert.equal(result.answer, "unknown");
    assert.match(result.reasons[1], new RegExp(words));
  }
});

test("an unavailable estimate is unknown and keeps its reason", () => {
  const missing = { status: "unavailable", low: null, middle: null, high: null, reason: "mystery has no known price." };
  assert.deepEqual(preflight(missing, relay()), { answer: "unknown", reasons: ["mystery has no known price."] });
});

test("a fresh plan reading at 100% may not fit, with or without an estimate", () => {
  for (const value of [estimate(1), null]) {
    assert.deepEqual(preflight(value, plan({ percent: 100 })), { answer: "may not fit", reasons: ["The 5 hour limit is 100% used."] });
  }
});

test("a fresh plan reading below 100% is unknown and shown", () => {
  const result = preflight(estimate(1), plan());
  assert.equal(result.answer, "unknown");
  assert.equal(result.reasons[0], "The 5 hour limit is 40% used.");
  assert.match(result.reasons[1], /size in dollars is not published/);
  assert.deepEqual(preflight(estimate(1), plan({ percent: 99.7 })).reasons[0], "The 5 hour limit is 99% used.");
});

test("an old plan reading is unknown, even at 100%", () => {
  for (const percent of [40, 100]) {
    const result = preflight(estimate(1), plan({ percent, fresh: false }));
    assert.equal(result.answer, "unknown");
    assert.match(result.reasons[0], new RegExp(`${percent}% used, but it is old`));
    assert.match(result.reasons[1], /size in dollars is not published/);
  }
});

test("a missing number never gives fits", () => {
  for (const bad of [undefined, null, NaN]) {
    for (const key of ["cap", "spent", "unpriced"]) assert.equal(preflight(estimate(1), relay({ [key]: bad })).answer, "unknown", `${key} ${bad}`);
    assert.equal(preflight({ ...estimate(1), high: bad }, relay()).answer, "unknown");
    assert.equal(preflight(estimate(1), plan({ percent: bad })).answer, "unknown");
    assert.equal(preflight(bad, relay()).answer, "unknown");
    assert.equal(preflight(estimate(1), bad).answer, "unknown");
  }
  assert.equal(preflight(estimate(1), plan({ percent: 100, fresh: undefined })).answer, "unknown");
});
