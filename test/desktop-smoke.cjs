"use strict";

const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const net = require("node:net");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { createPricer } = require("../desktop/pricing.cjs");

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const precise = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const money = value => (value > 0 && value < 0.01 ? precise : dollars).format(value);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function writeLines(file, lines) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, lines.map(line => JSON.stringify(line) + "\n").join(""));
}

// Synthetic logs: two Claude Code calls, one written twice as Claude Code does, and one Codex response.
function writeFixtureLogs(home, now) {
  const at = new Date(now - 60000).toISOString();
  const claude = (id, usage) => ({ type: "assistant", timestamp: at, sessionId: "smoke-session", cwd: "/work/smoke-project",
    gitBranch: "main", requestId: "req_" + id, message: { id, model: "claude-sonnet-5", role: "assistant", content: [], usage } });
  const first = { input_tokens: 100000, cache_creation_input_tokens: 200000, cache_read_input_tokens: 3000000, output_tokens: 50000,
    cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 200000 } };
  const second = { input_tokens: 40000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 10000 };
  writeLines(path.join(home, ".claude", "projects", "smoke", "session.jsonl"),
    [claude("msg_smoke_1", first), claude("msg_smoke_1", first), claude("msg_smoke_2", second)]);
  writeLines(path.join(home, ".codex", "sessions", "2026", "12", "01", "rollout-smoke.jsonl"), [
    { timestamp: at, type: "session_meta", payload: { id: "smoke-codex", cwd: "/work/smoke-project", model_provider: "openai" } },
    { timestamp: at, type: "turn_context", payload: { model: "gpt-6.1-sol", cwd: "/work/smoke-project" } },
    { timestamp: at, type: "token_usage_record", payload: { session_id: "smoke-codex", response_id: "resp_smoke_1",
      usage: { input_tokens: 200000, cached_input_tokens: 150000, cache_write_input_tokens: 0, output_tokens: 8000,
        reasoning_output_tokens: 2000, total_tokens: 208000 } } },
    { timestamp: at, type: "event_msg", payload: { type: "token_count", info: null, rate_limits: {
      primary: { used_percent: 42, window_minutes: 10080, resets_at: Math.floor(now / 1000) + 3 * 86400 },
      secondary: null, plan_type: "pro" } } },
  ]);
  // The same calls in the ledger's row shape, priced with the bundled list the app uses.
  const price = createPricer();
  return [
    { model: "claude-sonnet-5", input: 3300000, cached: 3000000, cacheWrite: 200000, cacheWrite1h: 200000, output: 50000 },
    { model: "claude-sonnet-5", input: 40000, cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: 10000 },
    { model: "gpt-6.1-sol", input: 200000, cached: 150000, cacheWrite: 0, cacheWrite1h: 0, output: 8000 },
  ].reduce((sum, row) => sum + price(row).cost, 0);
}

async function main() {
  const playwright = process.argv[2];
  if (!playwright || !path.isAbsolute(playwright)) throw new Error("Supply an absolute Playwright module path.");
  const { _electron, chromium } = require(playwright);
  const temp = mkdtempSync(path.join(tmpdir(), "harbor-smoke-"));
  const profile = path.join(temp, "profile");
  const home = path.join(temp, "home");
  mkdirSync(profile);
  // No price download during the test, so the bundled list sets every cost.
  writeFileSync(path.join(profile, "settings.json"), JSON.stringify({ autoPrices: false }));
  const expected = writeFixtureLogs(home, Date.now());
  assert.ok(expected > 0.5, "The fixture models must be in the bundled price list.");
  const port = await freePort();
  const relay = `http://127.0.0.1:${port}/v1/models`;
  const env = { ...process.env, USAGE_HARBOR_HOME: profile, USAGE_HARBOR_SCAN_HOME: home, USAGE_HARBOR_PORT: String(port) };
  delete env.OPENAI_ADMIN_KEY;
  const app = await _electron.launch({ executablePath: require("electron"), args: [path.resolve(__dirname, "../desktop/main.cjs")], env });
  const shots = process.env.HARBOR_SCREENSHOTS;
  try {
    const page = await app.firstWindow();
    const problems = [];
    page.on("pageerror", error => problems.push(error.message));

    await page.getByRole("heading", { name: "Your AI usage, already counted." }).waitFor();
    await page.locator("#found").getByText(/2 model calls/).waitFor();
    await page.locator("#found").getByText(/1 model call\b/).waitFor();
    // Claude Code was found, so first launch offers real Claude limits, unticked until the person chooses.
    await page.locator("#ob-statusline-row").waitFor();
    assert.equal(await page.locator("#ob-statusline").isChecked(), false);
    if (shots) await page.screenshot({ path: path.join(shots, "onboarding.png") });
    await page.locator("#finish").click();

    await page.locator("#overview-title").waitFor();
    await page.waitForFunction(text => document.getElementById("cost").textContent === text, money(expected));
    await page.locator("#limit-list").getByText("42% used").waitFor();
    // The Codex window is weekly, so its start and end fall on the same weekday and must show different dates.
    await page.locator("[name=window][value=codex]").check();
    const span = (await page.locator("#window-use-note").textContent()).split(", ").slice(1).join(", ").split(" to ");
    assert.equal(span.length, 2, "The window note names a start and an end.");
    assert.notEqual(span[0], span[1], "A weekly window must not read as starting and ending at the same moment.");
    await page.locator("[name=window][value=claude]").check();
    // Chart numbers read out from the keyboard, not from a mouse-only tooltip.
    await page.locator("#chart").press("End");
    assert.match(await page.locator("#chart-readout").textContent(), /Claude Code \$.* · Codex \$/);
    assert.equal(await page.locator("details, summary, [title]:is(.bar, .calendar span, .rhythm i)").count(), 0);
    if (shots) await page.screenshot({ path: path.join(shots, "overview.png"), fullPage: true });

    // The opt-in statusline bridge: install into the fixture home, feed the real script a payload, see actual limits,
    // then undo and find the settings as they were.
    if (process.platform !== "win32") {
      const settingsFile = path.join(home, ".claude", "settings.json");
      await page.evaluate(() => harbor.setStatusline(true));
      const command = JSON.parse(readFileSync(settingsFile, "utf8")).statusLine.command;
      assert.match(command, /usage-harbor-statusline/);
      const now = Math.floor(Date.now() / 1000);
      execFileSync("/bin/sh", ["-c", command], { input: JSON.stringify({ session_id: "smoke", cost: { total_cost_usd: 1.25 },
        rate_limits: { five_hour: { used_percentage: 37, resets_at: now + 3 * 3600 },
          seven_day: { used_percentage: 12, resets_at: now + 4 * 86400 } } }) });
      await page.locator("#limit-list").getByText("37% used").waitFor({ timeout: 45000 });
      const card = text => document.getElementById("statusline-state").textContent.includes(text);
      await page.waitForFunction(card, "last shared its limits");
      // A session billed to an API key shares no limits, so the card warns instead of claiming fresh ones.
      execFileSync("/bin/sh", ["-c", command], { input: JSON.stringify({ session_id: "smoke-key", cost: { total_cost_usd: 0.5 } }) });
      await page.waitForFunction(card, "ANTHROPIC_API_KEY", { timeout: 45000 });
      await page.locator("#limit-list").getByText("37% used").waitFor();
      await page.evaluate(() => harbor.setStatusline(false));
      assert.equal(JSON.parse(readFileSync(settingsFile, "utf8")).statusLine, undefined);
    }

    // The relay asks for credentials and explains retired 1.0.3 tokens.
    assert.equal((await fetch(relay)).status, 401);
    const retired = await fetch(relay, { headers: { Authorization: "Bearer uh_" + "a".repeat(43) } });
    assert.equal(retired.status, 401);
    assert.match((await retired.json()).error.message, /own (OpenAI )?(API )?key/i);

    await page.locator('a[href="#activity"]').first().click();
    await page.locator("#sessions").getByText("smoke-project").first().waitFor();
    // A session row opens the slide-over with focus on its title, and Escape gives focus back to the row.
    await page.locator("#sessions .row-link").first().press("Enter");
    await page.locator("#sheet[open]").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), "sheet-title");
    await page.keyboard.press("Escape");
    await page.locator("#sheet").waitFor({ state: "hidden" });
    assert.ok(await page.evaluate(() => document.activeElement.matches("#sessions .row-link")));
    await page.locator("#sessions .row-link").first().click();
    await page.locator("#sheet").getByRole("button", { name: "Close" }).click();
    await page.locator("#sheet").waitFor({ state: "hidden" });
    if (shots) await page.screenshot({ path: path.join(shots, "activity.png"), fullPage: true });
    await page.locator('a[href="#budgets"]').first().click();
    await page.locator("#plan-anthropic").fill("100");
    await page.locator("#plans-form button[type=submit]").click();
    // The connect snippet follows the system, and the Windows tab gives PowerShell lines.
    const snippet = page.locator("#connect-snippet");
    assert.match(await snippet.textContent(), process.platform === "win32" ? /^\$env:OPENAI_BASE_URL="http/ : /^export OPENAI_BASE_URL=http/);
    await page.locator("[name=shell][value=windows]").check();
    assert.match(await snippet.textContent(), /^\$env:OPENAI_BASE_URL="http:\/\/127\.0\.0\.1:\d+\S*"\n\$env:ANTHROPIC_BASE_URL="http/);
    if (shots) await page.screenshot({ path: path.join(shots, "budgets.png"), fullPage: true });
    await page.locator('a[href="#overview"]').first().click();
    await page.waitForFunction(() => document.getElementById("plan-ratio").textContent.trim() !== "");
    await page.locator('a[href="#settings"]').first().click();
    await page.locator("#sources").getByText("Claude Code").waitFor();
    // Add folder opens a modal sheet on the tool field. Tab stays inside, and Escape returns focus to the button.
    await page.locator("#add-folder").click();
    await page.locator("#folder-sheet[open]").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), "folder-tool");
    for (let i = 0; i < 5; i++) await page.keyboard.press("Tab");
    assert.ok(await page.evaluate(() => document.getElementById("folder-sheet").contains(document.activeElement)), "Tab left the sheet");
    await page.keyboard.press("Escape");
    await page.locator("#folder-sheet").waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => document.activeElement.id), "add-folder");
    if (shots) await page.screenshot({ path: path.join(shots, "settings.png"), fullPage: true });

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(420, 900));
    await page.waitForFunction(() => window.innerWidth < 440);
    for (const view of ["overview", "activity", "budgets", "settings"]) {
      await page.locator(`a[href="#${view}"]`).first().click();
      await page.locator(`#view-${view}`).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${view} overflows at 420 px`);
      if (shots) await page.screenshot({ path: path.join(shots, `narrow-${view}.png`), fullPage: true });
    }
    assert.deepEqual(problems, []);

    // On macOS and Windows, closing the window keeps the app and its relay running in the menu bar or tray.
    if (process.platform !== "linux") {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
      assert.equal((await fetch(relay)).status, 401);
    }
    console.log("PASS Electron first launch, log import, cost, plan limits, statusline bridge, relay credentials, every view at two widths");
  } finally {
    await app.close();
    rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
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
