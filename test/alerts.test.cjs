"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { alertsToSend, alertTitle, alertTimeFormatter, alertBody, limitName, isNewer, installerFor } = require("../desktop/alerts.cjs");

const LABELS = [["claude", "Claude"], ["codex", "Codex"], ["copilot", "Copilot"]];
const weekly = (usedPercent, resetsAt = "2026-12-04T15:00:20.000Z") =>
  ({ codex: { windows: [{ name: "weekly", usedPercent, resetsAt, runOutAt: null }] } });

test("an alert is sent once per window and level, and again only for a higher level", () => {
  let alerted = {};
  let result = alertsToSend(weekly(50), [80, 95], alerted, LABELS);
  assert.deepEqual(result.send, []);
  result = alertsToSend(weekly(82), [80, 95], result.alerted, LABELS);
  assert.deepEqual(result.send.map(({ label, level }) => [label, level]), [["Codex", 80]]);
  alerted = result.alerted;
  assert.deepEqual(alertsToSend(weekly(90), [80, 95], alerted, LABELS).send, []);
  // A reset time that drifts by seconds is the same window, so nothing repeats, even across an hour boundary.
  assert.deepEqual(alertsToSend(weekly(90, "2026-12-04T15:00:59.000Z"), [80, 95], alerted, LABELS).send, []);
  result = alertsToSend(weekly(90, "2026-12-04T14:59:59.000Z"), [80, 95], alerted, LABELS);
  assert.deepEqual(result.send, []);
  result = alertsToSend(weekly(90, "2026-12-04T15:00:01.000Z"), [80, 95], result.alerted, LABELS);
  assert.deepEqual(result.send, []);
  alerted = result.alerted;
  // Jumping past both levels sends only the highest.
  result = alertsToSend(weekly(97), [95, 80], alerted, LABELS);
  assert.deepEqual(result.send.map(({ level }) => level), [95]);
  // A new window starts again, and the old one drops out of what is saved.
  result = alertsToSend(weekly(85, "2026-12-11T15:00:00.000Z"), [80, 95], result.alerted, LABELS);
  assert.deepEqual(result.send.map(({ level }) => level), [80]);
  assert.equal(Object.keys(result.alerted).length, 1);
});

test("windows without a percent or a reset time never alert", () => {
  const limits = { claude: { windows: [{ name: "5 hour", usedPercent: null, resetsAt: "2026-12-01T18:00:00.000Z" }] },
    copilot: { windows: [{ name: "premium requests", usedPercent: 99, resetsAt: null }] } };
  assert.deepEqual(alertsToSend(limits, [80], {}, LABELS), { send: [], alerted: {} });
});

test("isNewer compares versions part by part", () => {
  assert.equal(isNewer("1.0.10", "1.0.9"), true);
  assert.equal(isNewer("1.1.0", "1.0.4"), true);
  assert.equal(isNewer("1.0.4", "1.0.4"), false);
  assert.equal(isNewer("1.0.3", "1.0.4"), false);
  assert.equal(isNewer("v1.0.5", "1.0.4"), false);
  assert.equal(isNewer("1.0", "1.0.4"), false);
});

test("installerFor picks this system's installer from a release and only from this repository", () => {
  const base = "https://github.com/Arittra-Bag/UsageHarbor/releases/download/v2.0.1/";
  const assets = ["SHA256SUMS.txt", "UsageHarbor-2.0.1-macOS-arm64.dmg", "UsageHarbor-2.0.1-macOS-x64.dmg", "UsageHarbor-2.0.1-Ubuntu-amd64.deb",
    "UsageHarbor-2.0.1-Ubuntu-arm64.deb", "UsageHarbor-2.0.1-Windows-arm64.exe", "UsageHarbor-2.0.1-Windows-x64.exe"]
    .map(name => ({ name, browser_download_url: base + name }));
  const pick = (platform, arch) => installerFor(assets, platform, arch)?.slice(base.length) ?? null;
  assert.deepEqual([pick("darwin", "arm64"), pick("darwin", "x64"), pick("win32", "x64"), pick("win32", "arm64"), pick("linux", "x64"), pick("linux", "arm64")],
    ["UsageHarbor-2.0.1-macOS-arm64.dmg", "UsageHarbor-2.0.1-macOS-x64.dmg", "UsageHarbor-2.0.1-Windows-x64.exe", "UsageHarbor-2.0.1-Windows-arm64.exe",
      "UsageHarbor-2.0.1-Ubuntu-amd64.deb", "UsageHarbor-2.0.1-Ubuntu-arm64.deb"]);
  // No installer for this system, an odd release or a link anywhere else gives nothing, and the window falls back to the notes.
  assert.equal(pick("freebsd", "x64"), null);
  assert.equal(installerFor(null, "darwin", "arm64"), null);
  assert.equal(installerFor([{ name: "UsageHarbor-2.0.1-macOS-arm64.dmg", browser_download_url: "https://example.com/UsageHarbor-2.0.1-macOS-arm64.dmg" }], "darwin", "arm64"), null);
  assert.equal(installerFor([{ name: "UsageHarbor-2.0.1-macOS-arm64.dmg", browser_download_url: base + "../../../evil/UsageHarbor-2.0.1-macOS-arm64.dmg" }], "darwin", "arm64"), null);
});

test("Copilot's monthly window shows under GitHub's name for the allowance, and other windows keep theirs", () => {
  // https://docs.github.com/en/copilot/get-started/plans calls it a monthly allowance of AI credits.
  assert.deepEqual(["premium requests", "weekly", "5 hour"].map(limitName), ["AI credits", "weekly", "5 hour"]);
});

test("run-out alerts are independent, once per window and respect the setting", () => {
  const limits = (runOutAt, reset = "2026-12-04T15:00:00.000Z") =>
    ({ codex: { windows: [{ name: "weekly", usedPercent: 40, windowMinutes: 300, resetsAt: reset, runOutAt }] } });
  const before = limits("2026-12-04T14:00:00.000Z");
  assert.equal(alertsToSend(before, [80], {}, LABELS).send.length, 0);
  let result = alertsToSend(before, [], {}, LABELS, true);
  assert.equal(result.send.length, 1);
  assert.equal(alertsToSend(before, [], result.alerted, LABELS, true).send.length, 0);
  assert.equal(alertsToSend(limits("2026-12-04T16:00:00.000Z"), [], {}, LABELS, true).send.length, 0);
  result = alertsToSend(limits("2026-12-11T14:00:00.000Z", "2026-12-11T15:00:00.000Z"), [], result.alerted, LABELS, true);
  assert.equal(result.send.length, 1);
  assert.equal(alertsToSend(before, [], {}, LABELS, true, false).send.length, 0);
});


test("disabled run-out alerts track reset drift without marking unsent alerts", () => {
  const limits = reset => ({ codex: { windows: [{ name: "weekly", usedPercent: 40, windowMinutes: 300,
    resetsAt: `2026-12-04T${reset}:00.000Z`, runOutAt: "2026-12-04T14:00:00.000Z" }] } });
  let sent = alertsToSend(limits("15:00"), [], {}, LABELS, true);
  let unsent = { alerted: {} };
  for (const reset of ["15:40", "16:20"]) {
    sent = alertsToSend(limits(reset), [], sent.alerted, LABELS, true, false);
    unsent = alertsToSend(limits(reset), [], unsent.alerted, LABELS, true, false);
    assert.equal(sent.send.length, 0);
    assert.equal(unsent.send.length, 0);
  }
  assert.equal(alertsToSend(limits("16:20"), [], sent.alerted, LABELS, true).send.length, 0);
  assert.equal(alertsToSend(limits("16:20"), [], unsent.alerted, LABELS, true).send.length, 1);
});


test("run-out alerts track each seat separately", () => {
  const window = { name: "weekly", usedPercent: 40, windowMinutes: 300, resetsAt: "2026-12-04T15:00:00.000Z", runOutAt: "2026-12-04T14:00:00.000Z" };
  const limits = { codex: { seat: "first", bySeat: [{ seat: "first", windows: [window] }, { seat: "second", windows: [window] }] } };
  const first = alertsToSend(limits, [], {}, LABELS, true);
  assert.deepEqual(first.send.map(item => item.seat), ["first", "second"]);
  assert.equal(alertsToSend(limits, [], first.alerted, LABELS, true).send.length, 0);
});


test("stale forecasts stay unsent per seat until a fresh reading arrives", () => {
  const window = { name: "weekly", usedPercent: 85, windowMinutes: 300, resetsAt: "2026-12-04T15:00:00.000Z", runOutAt: "2026-12-04T14:00:00.000Z" };
  const limits = stale => ({ codex: { seat: "first", usedSince: true, bySeat: [
    { seat: "first", usedSince: stale, windows: [window] }, { seat: "second", usedSince: false, windows: [window] }] } });
  const stale = alertsToSend(limits(true), [], {}, LABELS, true);
  assert.deepEqual(stale.send.map(alert => alert.seat), ["second"]);
  const fresh = alertsToSend(limits(false), [], stale.alerted, LABELS, true);
  assert.deepEqual(fresh.send.map(alert => alert.seat), ["first"]);
  assert.equal(alertsToSend(limits(false), [], fresh.alerted, LABELS, true).send.length, 0);
  const fallback = { codex: { usedSince: true, windows: [window] } };
  assert.equal(alertsToSend(fallback, [], {}, LABELS, true).send.length, 0);
  const threshold = alertsToSend(limits(true), [80], {}, LABELS).send;
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "2-digit", minute: "2-digit" });
  assert.equal(alertBody(threshold[0], formatter), "It resets 03:00 PM.");
  assert.match(alertBody(threshold[1], formatter), /At this pace it runs out/);
});


test("run-out warning choices use a fraction of each window", () => {
  const limits = (minutes, lead) => ({ codex: { windows: [{ name: "limit", usedPercent: 40, windowMinutes: minutes,
    resetsAt: "2026-12-04T15:00:00.000Z", runOutAt: new Date(Date.parse("2026-12-04T15:00:00.000Z") - lead * 60000).toISOString() }] } });
  const count = (window, choice) => alertsToSend(window, [], {}, LABELS, true, choice).send.length;
  assert.equal(count(limits(300, 29), "auto"), 0);
  assert.equal(count(limits(300, 30), "auto"), 1);
  assert.equal(count(limits(300, 14), "early"), 0);
  assert.equal(count(limits(300, 15), "early"), 1);
  assert.equal(count(limits(300, 20), "auto"), 0);
  assert.equal(count(limits(300, 20), "early"), 1);
  assert.equal(count(limits(10080, 1008), "auto"), 1);
  assert.equal(count(limits(300, 75), "off"), 0);
  assert.equal(count(limits(300, 29), "unknown"), 0);
  assert.equal(count(limits(300, 30), "unknown"), 1);
});

test("run-out alerts get their own title while threshold alerts keep percentage titles", () => {
  const window = { name: "5 hour", usedPercent: 26, resetsAt: "2026-12-04T15:00:00.000Z", runOutAt: "2026-12-04T14:00:00.000Z" };
  assert.equal(alertTitle({ label: "Codex", window, runOutOnly: true }, ""), "Codex 5 hour limit may run out before it resets");
  assert.equal(alertTitle({ label: "Codex", window, runOutOnly: true }, " (Work)"), "Codex (Work) 5 hour limit may run out before it resets");
  assert.equal(alertTitle({ label: "Codex", window }, " (Work)"), "Codex (Work) 5 hour limit at 26%");
});

test("alertTimeFormatter includes month and day when reset is 6 or more days away", () => {
  const base = Date.parse("2026-12-06T12:00:00.000Z");
  const when = alertTimeFormatter(() => base, "en-US", "UTC");
  const near = when.format(new Date("2026-12-08T15:30:00.000Z"));
  const far = when.format(new Date("2027-01-01T05:30:00.000Z"));
  assert.match(near, /Tuesday/);
  assert.doesNotMatch(near, /Dec/);
  assert.match(far, /Jan 1/);
  assert.doesNotMatch(far, /Friday/);
  const body = alertBody({ window: { resetsAt: "2027-01-01T05:30:00.000Z", runOutAt: null }, usedSince: false }, when);
  assert.match(body, /Jan 1/);
});
