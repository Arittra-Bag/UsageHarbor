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
    for (const metric of ["input", "output", "spend"]) {
      assert.equal(await page.locator("#" + metric).innerText(), "—");
    }
    await page.getByLabel("Client name").fill("Smoke test");
    await page.getByRole("button", { name: "Create client token" }).click();
    const token = await page.getByLabel("Local client token · shown once").inputValue();
    assert.match(token, /^uh_[A-Za-z0-9_-]{43}$/);
    await page.getByRole("button", { name: "Hide", exact: true }).click();
    assert.equal(await page.getByLabel("Local client token · shown once").inputValue(), "");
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
    assert.deepEqual(problems, []);
    console.log("PASS Electron desktop launch, blank state, token creation/revocation, masked key entry");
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
