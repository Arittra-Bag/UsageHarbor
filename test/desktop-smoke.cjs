"use strict";

const assert = require("node:assert/strict");
const { mkdtempSync, writeFileSync, rmSync } = require("node:fs");
const path = require("node:path");
const { tmpdir } = require("node:os");

async function main() {
  const playwright = process.argv[2];
  if (!playwright || !path.isAbsolute(playwright)) throw new Error("Supply an absolute Playwright module path.");
  const { _electron, chromium } = require(playwright);
  const temp = mkdtempSync(path.join(tmpdir(), "harbor-smoke-"));
  const main = path.resolve(__dirname, "../desktop/main.cjs");
  const seeded = require("../desktop/ledger.cjs").openLedger(path.join(temp, "usage.sqlite"));
  seeded.record({ at: new Date().toISOString(), client: "fixture", endpoint: "/v1/responses", model: "fixture-model",
    status: 200, milliseconds: 9, input: 2_000_000, cached: 0, output: 500_000, reasoning: null });
  seeded.record({ at: new Date().toISOString(), client: "script", endpoint: "/v1/responses", model: "fixture-mini",
    status: 200, milliseconds: 4, input: 1_000_000, cached: 500_000, output: 0, reasoning: null });
  seeded.close();
  const entry = path.join(temp, "fixture.cjs");
  writeFileSync(entry, `require('electron').app.setPath("userData", ${JSON.stringify(temp)}); require(${JSON.stringify(main)});`);
  const app = await _electron.launch({ executablePath: require("electron"), args: [entry] });
  try {
    const page = await app.firstWindow();
    const problems = [];
    page.on("pageerror", error => problems.push(error.message));
    await page.getByRole("heading", { name: "Usage overview" }).waitFor();
    await page.getByLabel("Local base URL").waitFor();
    assert.equal(await page.getByLabel("Local base URL").inputValue(), "http://127.0.0.1:8766/v1");
    assert.equal(await page.locator("#spend").innerText(), "—");
    assert.equal(await page.locator("#estimate").innerText(), "—");
    assert.match(await page.locator("#estimate-note").innerText(), /Unpriced calls: 2/);
    assert.match(await page.locator("#forecast-note").innerText(), /Needs 56 days/);
    await page.getByLabel("Client name").fill("Smoke test");
    await page.getByRole("button", { name: "Create client token" }).click();
    const token = await page.getByLabel("Local client token · shown once").inputValue();
    assert.match(token, /^uh_[A-Za-z0-9_-]{43}$/);
    await page.getByRole("button", { name: "Hide", exact: true }).click();
    assert.equal(await page.getByLabel("Local client token · shown once").inputValue(), "");
    await page.getByLabel("Daily cap").fill("1");
    await page.getByRole("button", { name: "Save daily cap for Smoke test" }).click();
    await page.getByText("$0.00 of $1.00 · 24 h").waitFor();
    await page.getByRole("button", { name: "Revoke Smoke test" }).click();
    await page.getByRole("button", { name: "Revoke Smoke test" }).waitFor({ state: "detached" });

    await page.getByRole("button", { name: "Settings" }).click();
    const input = page.getByLabel("Project API key", { exact: true });
    const fixture = "sk-" + "fixture_" + "f".repeat(20);
    await input.focus();
    await page.keyboard.insertText(fixture);
    assert.equal(await input.inputValue(), fixture);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("project-key").value === "");
    assert.equal(await input.inputValue(), "");

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByLabel("fixture-model input price").fill("2");
    await page.getByLabel("fixture-model output price").fill("8");
    await page.getByRole("button", { name: "Save fixture-model prices" }).click();
    await page.getByText("Saved fixture-model.").waitFor();
    await page.getByLabel("fixture-mini input price").fill("1");
    await page.getByLabel("fixture-mini cached input price").fill("0.1");
    await page.getByLabel("fixture-mini output price").fill("4");
    await page.getByRole("button", { name: "Save fixture-mini prices" }).click();
    await page.getByText("Saved fixture-mini.").waitFor();
    if (process.env.HARBOR_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.HARBOR_SCREENSHOTS, "settings.png") });
    await page.getByRole("button", { name: "Done" }).click();
    // fixture-model: 2M input x $2 + 0.5M output x $8 = $8. fixture-mini: 0.5M x $1 + 0.5M x $0.10 = $0.55.
    await page.waitForFunction(() => document.getElementById("estimate").textContent === "$8.55");
    assert.match(await page.locator("#calls").innerText(), /\$8\.00/);
    assert.match(await page.locator("#pareto-models").innerText(), /fixture-model\s*Top 80%/);
    assert.equal(await page.locator("#cache-rate").innerText(), "16.7%");
    // Same fixture-model tokens at fixture-mini prices: 2M x $1 + 0.5M x $4 = $4, which is 50% less.
    assert.match(await page.locator("#whatif").innerText(), /fixture-mini\s*\$4\.00 \(-50%\)/);
    if (process.env.HARBOR_SCREENSHOTS) {
      await page.screenshot({ path: path.join(process.env.HARBOR_SCREENSHOTS, "overview.png"), fullPage: true });
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(420, 900));
      await page.waitForFunction(() => window.innerWidth < 440);
      await page.screenshot({ path: path.join(process.env.HARBOR_SCREENSHOTS, "narrow.png"), fullPage: true });
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    assert.deepEqual(problems, []);
    console.log("PASS Electron desktop launch, token creation/revocation, masked key entry, model price cost estimate");
  } finally {
    await app.close();
    rmSync(temp, { recursive: true, force: true });
  }

  const browser = await chromium.launch({ executablePath: chromium.executablePath() });
  try {
    const page = await browser.newPage();
    await page.goto("file://" + path.resolve(__dirname, "../site/index.html"));
    await page.getByRole("heading", { level: 1 }).waitFor();
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    }
    console.log("PASS Chromium landing page at mobile and desktop widths");
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
