"use strict";

const assert = require("node:assert/strict");
const { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const net = require("node:net");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { createHash } = require("node:crypto");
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

const mkdirp = dir => (mkdirSync(dir, { recursive: true }), dir);

function writeLines(file, lines) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, lines.map(line => JSON.stringify(line) + "\n").join(""));
}

// Synthetic logs: two Claude Code calls, one written twice as Claude Code does, one Codex response and a Copilot CLI
// quota snapshot.
function writeFixtureLogs(home, now) {
  const nowDate = new Date(now);
  const startOfUtcDay = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate());
  const at = new Date(Math.max(now - 60000, startOfUtcDay)).toISOString();
  const claude = (id, usage) => ({ type: "assistant", timestamp: at, sessionId: "smoke-session", cwd: "/work/smoke-project",
    gitBranch: "main", entrypoint: "claude-vscode", requestId: "req_" + id, message: { id, model: "claude-sonnet-5", role: "assistant", content: [], usage } });
  const first = { input_tokens: 100000, cache_creation_input_tokens: 200000, cache_read_input_tokens: 3000000, output_tokens: 50000,
    cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 200000 } };
  const second = { input_tokens: 40000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 10000 };
  writeLines(path.join(home, ".claude", "projects", "smoke", "session.jsonl"),
    [claude("msg_smoke_1", first), claude("msg_smoke_1", first), claude("msg_smoke_2", second)]);
  writeLines(path.join(home, ".codex", "sessions", "2026", "12", "01", "rollout-smoke.jsonl"), [
    { timestamp: at, type: "session_meta", payload: { id: "smoke-codex", cwd: "/work/smoke-project", model_provider: "openai", originator: "codex_cli_rs" } },
    { timestamp: at, type: "turn_context", payload: { model: "gpt-6.1-sol", cwd: "/work/smoke-project" } },
    { timestamp: at, type: "token_usage_record", payload: { session_id: "smoke-codex", response_id: "resp_smoke_1",
      usage: { input_tokens: 200000, cached_input_tokens: 150000, cache_write_input_tokens: 0, output_tokens: 8000,
        reasoning_output_tokens: 2000, total_tokens: 208000 } } },
    { timestamp: at, type: "event_msg", payload: { type: "token_count", info: null, rate_limits: {
      primary: { used_percent: 42, window_minutes: 10080, resets_at: Math.floor(now / 1000) + 3 * 86400 },
      secondary: null, plan_type: "pro" } } },
  ]);
  // A helper call's snapshot carries no billed tokens, so the cost total stays the three calls above.
  const resetDate = new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() + 1, 1)).toISOString();
  writeLines(path.join(home, ".copilot", "session-state", "smoke-copilot", "events.jsonl"), [
    { type: "model.model_call_success", id: "smoke-copilot-call", timestamp: at, parentId: null, data: { kind: "model_call_success",
      requestId: "smoke-copilot-req", modelCall: { model: "claude-sonnet-5.5", initiator: "agent" },
      quotaSnapshots: { premium_interactions: { isUnlimitedEntitlement: false, entitlementRequests: 300, usedRequests: 75,
        remainingPercentage: 75, resetDate } } } },
  ]);
  // The same calls in the ledger's row shape, priced with the bundled list the app uses.
  const price = createPricer();
  return [
    { model: "claude-sonnet-5", input: 3300000, cached: 3000000, cacheWrite: 200000, cacheWrite1h: 200000, output: 50000 },
    { model: "claude-sonnet-5", input: 40000, cached: 0, cacheWrite: 0, cacheWrite1h: 0, output: 10000 },
    { model: "gpt-6.1-sol", input: 200000, cached: 150000, cacheWrite: 0, cacheWrite1h: 0, output: 8000 },
  ].reduce((sum, row) => sum + price(row).cost, 0);
}

// Three Claude folders signed in to three organizations. The work seat's cached usage is past the first alert mark, and
// its alert counts as already sent, so the run raises no desktop notification. The side seat has room, and the default
// folder has no reading yet. Only the approved account keys are written. The default one is personal, so, as Claude Code
// writes it, its organization is named after the email and its plan is only the organization type.
function writeFixtureAccounts(home, now) {
  const login = (org, name, type, tier) => ({ accountUuid: "acct-smoke", emailAddress: "smoke@example.com", organizationUuid: org,
    organizationName: name, organizationType: type, seatTier: tier, organizationRole: "member" });
  const resetsAt = new Date(now + 2 * 3600000).toISOString();
  writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ oauthAccount: login("org-smoke-home", "smoke@example.com's Organization", "claude_max", null) }));
  mkdirSync(path.join(home, ".claude-work"));
  writeFileSync(path.join(home, ".claude-work", ".claude.json"), JSON.stringify({ oauthAccount: login("org-smoke-work", "Acme", "claude_team", "standard"),
    cachedUsageUtilization: { fetchedAtMs: now - 120000, utilization: { five_hour: { utilization: 96, resets_at: resetsAt },
      seven_day: { utilization: 20, resets_at: new Date(now + 72 * 3600000).toISOString() } } } }));
  // The work folder's own session, which the switch card resumes elsewhere. It holds no usage, so no cost changes.
  writeLines(path.join(home, ".claude-work", "projects", "-work-smoke-project", "smoke-work.jsonl"), [{ type: "user", sessionId: "smoke-work" }]);
  mkdirSync(path.join(home, ".claude-side"));
  writeFileSync(path.join(home, ".claude-side", ".claude.json"), JSON.stringify({ oauthAccount: login("org-smoke-side", "Side", "claude_pro", "pro"),
    cachedUsageUtilization: { fetchedAtMs: now - 120000, utilization: { five_hour: { utilization: 30, resets_at: resetsAt } } } }));
  // Two Gemini CLI folders: a chat with no usage in the default one, and a second home that holds .gemini.
  writeFileSync(path.join(mkdirp(path.join(home, ".gemini", "tmp", "smoke-project")), ".project_root"), "/work/smoke-project");
  writeLines(path.join(home, ".gemini", "tmp", "smoke-project", "chats", "session-2026-12-01T10-00-smoke-ge.jsonl"), [{ sessionId: "smoke-gemini", kind: "main" }]);
  mkdirp(path.join(home, ".gemini-team", ".gemini", "tmp"));
  const seat = createHash("sha256").update("org-smoke-work").digest("hex").slice(0, 16);
  return { [`claude|${seat}|5 hour|${Date.parse(resetsAt)}`]: 95 };
}

// Overview and settings in both themes, for the design record. With card set, only the anchor element is shot.
async function shootThemes(page, shots, name, anchor, card = false) {
  for (const theme of ["light", "dark"]) {
    // The setting drives the window chrome. Under Playwright the page's media query needs emulating as well.
    await page.evaluate(value => harbor.setSetting("theme", value), theme);
    await page.emulateMedia({ colorScheme: theme });
    await page.waitForFunction(dark => matchMedia("(prefers-color-scheme: dark)").matches === dark, theme === "dark");
    await page.locator(anchor).evaluate(node => node.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(400);
    const file = path.join(shots, `${name}-${theme}.png`);
    await (card ? page.locator(anchor).screenshot({ path: file }) : page.screenshot({ path: file }));
  }
  await page.evaluate(() => harbor.setSetting("theme", "system"));
  await page.emulateMedia({ colorScheme: null });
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
  const expected = writeFixtureLogs(home, Date.now());
  const alerted = writeFixtureAccounts(home, Date.now());
  // A known newer release, and no update check, so the banner shows the same thing on every run.
  const release = "https://github.com/Arittra-Bag/UsageHarbor/releases/";
  const latestRelease = { version: "99.0.0", url: release + "tag/v99.0.0", download: release + "download/v99.0.0/UsageHarbor-99.0.0-macOS-arm64.dmg" };
  writeFileSync(path.join(profile, "settings.json"), JSON.stringify({ autoPrices: false, alerted, checkUpdates: false, latestRelease,
    // Old enough for the fit survey prompt, which still waits behind the update banner until the last checks.
    firstRunAt: Date.now() - 8 * 86400000 }));
  assert.ok(expected > 0.5, "The fixture models must be in the bundled price list.");
  const port = await freePort();
  const relay = `http://127.0.0.1:${port}/v1/models`;
  const env = { ...process.env, USAGE_HARBOR_HOME: profile, USAGE_HARBOR_SCAN_HOME: home, USAGE_HARBOR_PORT: String(port) };
  // The app reads these folders too, so a real one set in the shell must not reach the test.
  for (const name of ["OPENAI_ADMIN_KEY", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "GEMINI_CLI_HOME"]) delete env[name];
  const app = await _electron.launch({ executablePath: require("electron"), args: [path.resolve(__dirname, "../desktop/main.cjs")], env });
  const shots = process.env.HARBOR_SCREENSHOTS;
  try {
    const page = await app.firstWindow();
    const problems = [];
    page.on("pageerror", error => problems.push(error.message));
    // A blocked or missing icon shows up here, not as a page error.
    page.on("console", message => { if (/Content Security Policy|ERR_FILE_NOT_FOUND/.test(message.text())) problems.push(message.text()); });

    await page.getByRole("heading", { name: "Your AI usage, already counted." }).waitFor();
    await page.locator("#found").getByText(/2 model calls/).waitFor();
    await page.locator("#found").getByText(/1 model call\b/).waitFor();
    // Claude Code was found, so first launch offers real Claude limits, unticked until the person chooses.
    await page.locator("#ob-statusline-row").waitFor();
    assert.equal(await page.locator("#ob-statusline").isChecked(), false);
    if (shots) await page.screenshot({ path: path.join(shots, "onboarding.png") });
    await page.locator("#finish").click();

    await page.locator("#overview-title").waitFor();
    // A newer release offers this system's installer, with its notes one click away.
    await page.locator("#update").getByRole("button", { name: "Download 99.0.0" }).waitFor();
    assert.ok(await page.locator("#open-release-notes").isVisible(), "The notes button sits beside the download.");
    if (shots) await page.locator("#update").screenshot({ path: path.join(shots, "update-banner.png") });
    // Under the buttons sits the install command for this system, with its own Copy button.
    assert.equal(await page.locator("#install-command").textContent(), process.platform === "win32"
      ? "irm https://usage-harbor.vercel.app/install.ps1 | iex" : "curl -fsSL https://usage-harbor.vercel.app/install.sh | sh");
    assert.match(await page.locator("#install-note").textContent(), process.platform === "win32" ? /in PowerShell/ : /in Terminal/);
    assert.ok(await page.locator("#update [data-copy=install-command]").isVisible(), "The install command has a Copy button.");
    assert.ok(await page.locator("#survey").isHidden(), "The survey prompt waits while the update banner shows.");
    // This copy runs from source, so it cannot replace itself. An installed one offers Update and restart in place of
    // the download and shows how far it got.
    const restart = await page.evaluate(() => {
      const saved = state.update;
      const seen = [];
      for (const progress of [null, { step: "download", share: 0.42 }, { step: "install" }]) {
        state.update = { ...saved, restart: true, progress };
        render();
        const button = document.getElementById("install-update");
        seen.push([button.textContent, button.disabled, getComputedStyle(button).display !== "none",
          getComputedStyle(document.getElementById("open-release")).display === "none"]);
      }
      state.update = saved;
      render();
      return seen;
    });
    assert.deepEqual(restart, [["Update and restart", false, true, true], ["Downloading 42%", true, true, true], ["Installing…", true, true, true]]);
    assert.ok(await page.locator("#install-update").isHidden(), "A copy run from source keeps the download.");
    await page.waitForFunction(text => document.getElementById("cost").textContent === text, money(expected));
    await page.locator("#limit-list").getByText("42% used").waitFor();
    // Only the work and side seats have readings, so each gets its own row, named without the email, with its source and age.
    const limitsCard = page.locator("#limits");
    await limitsCard.locator(".seat").getByText("work · Acme · Standard").waitFor();
    await limitsCard.getByText(/^Cached by Claude Code · \d+ min ago$/).first().waitFor();
    // Codex and Copilot CLI both read their limits from logs.
    await limitsCard.getByText(/^Logs · /).nth(1).waitFor();
    assert.ok(!(await limitsCard.textContent()).includes("@example.com"), "The limits card must not show an email.");
    assert.ok(!(await page.locator("#view-overview").textContent()).includes("@example.com"), "The overview must not show an email.");
    // Claude names the default seat's tier as its plan, as Codex names its plan.
    const claudePlan = limitsCard.locator(".limit-head", { hasText: "Claude Code" }).getByText(/ plan$/);
    await claudePlan.waitFor();
    // Three seats each show their tier in their own row, but the card head names one plan: the default seat's.
    assert.deepEqual(await claudePlan.allTextContents(), ["Max plan"]);
    // The work seat is past the first mark, so the switch card opens. It pre-picks side, which has the most room, and
    // shows each folder's room. The default folder has no reading yet, so it comes after.
    const switchCard = page.locator("#switch");
    await switchCard.getByRole("heading", { name: "Switch to side" }).waitFor();
    // Gemini CLI has two folders too, so its folder follows in a group of its own. It has no limit reading.
    assert.deepEqual(await page.locator("#switch-to optgroup").evaluateAll(groups => groups.map(group => group.label)), ["Claude Code", "Gemini CLI"]);
    assert.deepEqual(await page.locator("#switch-to option").allTextContents(),
      ["side · Side · Pro · 30% used", "Personal · Max · no reading yet", "team · no limit reading"]);
    // A timeout here names what the card shows instead, so a failure on another platform explains itself.
    const showCard = async error => { throw new Error(`The switch card shows: ${await switchCard.textContent()}`, { cause: error }); };
    // The command resumes the newest session among the work folder's own files, not the newest of any folder.
    await page.waitForFunction(() => /claude --resume smoke-work\b/.test(document.getElementById("switch-command").textContent)).catch(showCard);
    assert.match(await page.locator("#switch-session").textContent(), /^Your latest Claude Code session in work, /);
    const command = await page.locator("#switch-command").textContent();
    // PowerShell sets the variable for this one command and puts the old value back, even after Ctrl+C.
    const powershell = `& { $old = $env:CLAUDE_CONFIG_DIR; try { $env:CLAUDE_CONFIG_DIR = '${path.join(home, ".claude-side")}'; claude --resume smoke-work } finally { $env:CLAUDE_CONFIG_DIR = $old } }`;
    // A POSIX shell expands ~ after =, so that line starts at the home folder. PowerShell keeps the full path.
    assert.equal(command, process.platform === "win32" ? powershell
      : "CLAUDE_CONFIG_DIR=~/'.claude-side' claude --resume smoke-work");
    assert.ok(await page.locator("#switch-cross").isVisible(), "A move from a Team seat to a personal one must warn.");
    assert.ok(await page.locator("#switch-notes li").count() > 0);
    await page.locator("[name=switch-shell][value=windows]").check();
    assert.equal(await page.locator("#switch-command").textContent(), powershell);
    await page.locator("[name=switch-shell][value=posix]").check();
    // The handoff strip: the route stays dashed until a folder is picked, then draws toward it.
    const flow = page.locator("#switch-flow");
    assert.match(await flow.getAttribute("class"), /phase-open/);
    await page.locator("#switch-to").selectOption({ index: 0 });
    await page.waitForFunction(() => parseFloat(getComputedStyle(document.querySelector("#switch-flow .r-draw")).strokeDashoffset) === 0);
    assert.match(await flow.getAttribute("class"), /phase-picked/);
    // The copy runs only on this click, from the work folder's own file: the token travels and side takes a check.
    await page.locator("#switch-copy").click();
    await page.waitForFunction(() => getComputedStyle(document.querySelector("#switch-flow .ok")).opacity === "1").catch(showCard);
    // Prose starts paths at ~, never the full home path. Windows writes the same short path with its own separator.
    assert.equal(await page.locator("#switch-copied").textContent(),
      `Copied the session file to ${path.join("~", ".claude-side", "projects", "-work-smoke-project", "smoke-work.jsonl")}.`);
    // A second copy finds the same file there and writes nothing.
    const sideCopy = path.join(home, ".claude-side", "projects", "-work-smoke-project", "smoke-work.jsonl");
    await page.locator("#switch-copy").click();
    await page.waitForFunction(text => document.getElementById("switch-copied").textContent === text,
      `The session file at ${path.join("~", ".claude-side", "projects", "-work-smoke-project", "smoke-work.jsonl")} is already up to date.`).catch(showCard);
    // A copy in the target that moved on its own is never overwritten: the route turns clay and nothing travels.
    writeFileSync(sideCopy, "turns made only here\n");
    await page.locator("#switch-copy").click();
    await page.waitForFunction(text => document.getElementById("switch-copied").textContent === text,
      "The target already has a different copy of this session, so nothing was copied. Resume it in the folder you used last.").catch(showCard);
    assert.match(await flow.getAttribute("class"), /phase-fail/);
    assert.equal(readFileSync(sideCopy, "utf8"), "turns made only here\n");
    await page.waitForFunction(() => getComputedStyle(document.querySelector("#switch-flow .ok")).opacity === "0");
    assert.match(await switchCard.textContent(), /Usage Harbor only copies on your click/);
    // With no session in the folder being left there is no command, and the card says so.
    const workSession = path.join(home, ".claude-work", "projects", "-work-smoke-project", "smoke-work.jsonl");
    rmSync(workSession);
    await page.locator("#switch-to").selectOption({ index: 1 });
    await page.waitForFunction(() => document.getElementById("switch-session").textContent
      === "No Claude Code session was found in work, so there is no command to show.").catch(showCard);
    assert.ok(await page.locator("#switch-body").isHidden() && await flow.isHidden());
    writeLines(workSession, [{ type: "user", sessionId: "smoke-work" }]);
    await page.locator("#switch-to").selectOption({ index: 0 });
    await page.waitForFunction(() => /claude --resume smoke-work\b/.test(document.getElementById("switch-command").textContent)).catch(showCard);
    if (shots) await shootThemes(page, shots, "switch-flow", "#switch", true);
    // The shell choice is shared with the relay snippet, so this platform's default goes back before that check.
    await page.locator(`[name=switch-shell][value=${process.platform === "win32" ? "windows" : "posix"}]`).check();
    // Picking the Gemini CLI folder turns the card to Gemini CLI: GEMINI_CLI_HOME names the folder that holds .gemini.
    await page.locator("#switch-to").selectOption({ index: 2 });
    await page.waitForFunction(() => /gemini --resume smoke-gemini\b/.test(document.getElementById("switch-command").textContent)).catch(showCard);
    assert.equal(await page.locator("#switch-why").textContent(),
      "No limit data for Gemini CLI. Continue in another account folder. Usage Harbor only copies on your click.");
    assert.match(await page.locator("#switch-session").textContent(), /^Your latest Gemini CLI session in the default folder, /);
    if (process.platform !== "win32") assert.equal(await page.locator("#switch-command").textContent(), "GEMINI_CLI_HOME=~/'.gemini-team' gemini --resume smoke-gemini");
    assert.match(await page.locator("#switch-notes").textContent(), /GEMINI_FORCE_ENCRYPTED_FILE_STORAGE/);
    await page.locator("#switch-copy").click();
    await page.waitForFunction(text => document.getElementById("switch-copied").textContent === text,
      `Copied the session file to ${path.join("~", ".gemini-team", ".gemini", "tmp", "smoke-project", "chats", "session-2026-12-01T10-00-smoke-ge.jsonl")}.`).catch(showCard);
    assert.equal(readFileSync(path.join(home, ".gemini-team", ".gemini", "tmp", "smoke-project", ".project_root"), "utf8"), "/work/smoke-project");
    if (shots) await shootThemes(page, shots, "switch-gemini", "#switch", true);
    await page.locator("#switch-to").selectOption({ index: 0 });
    await page.waitForFunction(() => /claude --resume smoke-work\b/.test(document.getElementById("switch-command").textContent)).catch(showCard);
    // The steps stay open while focus is inside them, so focus leaves the Copy button before the card collapses.
    await page.evaluate(() => document.activeElement.blur());
    // Below the first mark the card stays, collapsed: one line names the busiest seat and a button opens the rest.
    const switchOpen = page.locator("#switch-open");
    const collapse = async () => {
      await page.evaluate(() => harbor.setThresholds([97]));
      await switchCard.getByRole("heading", { name: "Continue in another folder" }).waitFor();
      assert.equal(await switchOpen.getAttribute("aria-expanded"), "false");
      assert.ok(await page.locator("#switch-pick").isHidden() && await page.locator("#switch-more").isHidden(), "Collapsed hides the picker and steps.");
    };
    await collapse();
    assert.equal(await page.locator("#switch-why").textContent(),
      "Claude Code on work · Acme · Standard is at 96% of its limit. Continue in another account folder. Usage Harbor only copies on your click.");
    if (shots) await shootThemes(page, shots, "switch-collapsed", "#switch", true);
    // From the keyboard: Enter opens the picker, strip and command, focus stays on the button, and Enter closes them.
    await switchOpen.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.getElementById("switch-open").getAttribute("aria-expanded") === "true");
    assert.ok(await page.locator("#switch-pick").isVisible() && await page.locator("#switch-command").isVisible());
    assert.equal(await page.evaluate(() => document.activeElement.id), "switch-open");
    if (shots) await shootThemes(page, shots, "switch-opened", "#switch", true);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.getElementById("switch-open").getAttribute("aria-expanded") === "false");
    // Back to the usual marks, the full card returns without the button.
    const uncollapse = async () => {
      await page.evaluate(() => harbor.setThresholds([80, 95]));
      await switchCard.getByRole("heading", { name: "Switch to side" }).waitFor();
      assert.ok(await switchOpen.isHidden() && await page.locator("#switch-command").isVisible());
    };
    await uncollapse();
    // The Codex window is weekly, so its start and end fall on the same weekday and must show different dates.
    await page.locator("[name=window][value=codex]").check();
    await page.waitForFunction(() => document.getElementById("window-use-note").textContent.startsWith("Codex"));
    const span = (await page.locator("#window-use-note").textContent()).split(", ").slice(1).join(", ").split(" to ");
    assert.equal(span.length, 2, "The window note names a start and an end.");
    assert.notEqual(span[0], span[1], "A weekly window must not read as starting and ending at the same moment.");
    await page.locator("[name=window][value=claude]").check();
    await page.waitForFunction(() => document.getElementById("window-use-note").textContent.startsWith("Claude Code"));
    // A scope change the person makes morphs through a view transition. A background refresh never does.
    await page.evaluate(() => {
      window.morphs = 0;
      const start = document.startViewTransition.bind(document);
      document.startViewTransition = update => { window.morphs++; return start(update); };
    });
    await page.locator("[name=range][value='7']").check();
    await page.waitForFunction(() => window.morphs === 1 && document.getElementById("cost-title").textContent.startsWith("Last 7 days"));
    await page.evaluate(() => refresh());
    assert.equal(await page.evaluate(() => window.morphs), 1, "A background refresh must not morph.");
    // Under reduced motion nothing morphs and the total lands on its final value in the same task as the click.
    await page.emulateMedia({ reducedMotion: "reduce" });
    // What shows must be the final value for the state the window holds. A refresh may change the data meanwhile, so
    // each check reads the state in the same task as the text, and a roll would show a value in between.
    const windowCost = value => page.evaluate(value => {
      if (value) document.querySelector(`[name=window][value=${value}]`).click();
      const use = state.windowUse?.[windowPick] ?? {};
      return { shown: document.getElementById("window-cost").textContent, final: `${money(use.cost ?? 0)} across ${plural(use.calls ?? 0, "call", "calls")}` };
    }, value);
    const codex = await windowCost("codex");
    assert.equal(codex.shown, codex.final);
    await page.waitForTimeout(400);
    const settled = await windowCost(null);
    assert.equal(settled.shown, settled.final);
    const claude = await windowCost("claude");
    assert.equal(claude.shown, claude.final);
    assert.notEqual(codex.final, claude.final);
    await page.locator("[name=range][value='30']").check();
    await page.waitForFunction(() => document.getElementById("cost-title").textContent.startsWith("Last 30 days"));
    assert.equal(await page.evaluate(() => window.morphs), 1, "Reduced motion must not morph.");
    await page.emulateMedia({ reducedMotion: null });
    // Chart numbers read out from the keyboard, not from a mouse-only tooltip.
    // A bar under the resting mouse would take the readout from the keyboard, so the pointer leaves the chart first.
    await page.mouse.move(1, 1);
    await page.locator("#chart").press("End");
    assert.match(await page.locator("#chart-readout").textContent(), /Claude Code \$.* · Codex \$/);
    assert.equal(await page.locator("details, summary, [title]:is(.bar, .calendar span, .rhythm i)").count(), 0);
    if (shots) await page.screenshot({ path: path.join(shots, "overview.png"), fullPage: true });
    // Tool and maker marks are masks in the text colour, Claude Code's included, so no mark keeps a colour of its own.
    const claudeMark = page.locator("#legend li", { hasText: "Claude Code" }).locator(".logo.mask[style*='claude-code.svg']");
    await claudeMark.waitFor();
    assert.equal(await claudeMark.getAttribute("aria-hidden"), "true");
    assert.equal(await page.locator("img.logo").count(), 0);
    assert.ok(await page.locator("#legend .logo.mask[style*='codex.svg']").count() > 0);
    assert.ok(await page.locator("#models .logo.mask[style*='maker-anthropic.svg']").count() > 0);
    assert.ok(await page.locator("#models .logo.mask[style*='maker-openai.svg']").count() > 0);
    // A project row opens its plan in the slide-over: the suggestion, then every card, a quiet line where one has nothing yet.
    await page.locator("#projects .row-link").first().click();
    await page.locator("#sheet[open]").waitFor();
    assert.equal(await page.locator("#sheet-kicker").textContent(), "Project");
    await page.locator("#sheet .plan-card").first().waitFor();
    assert.equal(await page.locator("#sheet .plan-card").count(), 6);
    assert.equal(await page.locator("#sheet .plan-card").first().locator(".chip").textContent(), "Suggested");
    await page.keyboard.press("Escape");
    await page.locator("#sheet").waitFor({ state: "hidden" });
    assert.ok(await page.evaluate(() => document.activeElement.matches("#projects .row-link")));

    // The opt-in statusline bridge: install into the fixture home, feed the real script a payload, see actual limits,
    // then undo and find the settings as they were.
    if (process.platform !== "win32") {
      const settingsFile = path.join(home, ".claude", "settings.json");
      // Each Claude folder has its own control, named by its folder, and each writes only its own settings.
      await page.locator('a[href="#settings"]').first().click();
      const bridge = page.locator("#statusline-list");
      const work = bridge.getByRole("button", { name: "Show real limits from the work Claude Code folder" });
      await work.waitFor();
      await bridge.getByRole("button", { name: "Show real limits from the side Claude Code folder" }).waitFor();
      assert.equal(await bridge.getByRole("button").count(), 3);
      assert.equal(await bridge.locator("li", { hasText: "work" }).locator("code").textContent(), "~/.claude-work");
      await bridge.getByRole("button", { name: "Show real limits from the default Claude Code folder" }).click();
      const undo = bridge.getByRole("button", { name: "Undo the limits line in the default Claude Code folder" });
      await undo.waitFor();
      assert.equal(await undo.textContent(), "Undo");
      assert.ok(await work.isVisible());
      for (const other of [".claude-work", ".claude-side"]) assert.ok(!existsSync(path.join(home, other, "settings.json")), "Only the default folder's settings change.");
      if (shots) await shootThemes(page, shots, "bridge", "#statusline-list", true);
      await page.locator('a[href="#overview"]').first().click();
      const command = JSON.parse(readFileSync(settingsFile, "utf8")).statusLine.command;
      assert.match(command, /usage-harbor-statusline/);
      const now = Math.floor(Date.now() / 1000);
      execFileSync("/bin/sh", ["-c", command], { input: JSON.stringify({ session_id: "smoke", cost: { total_cost_usd: 1.25 },
        rate_limits: { five_hour: { used_percentage: 37, resets_at: now + 3 * 3600 },
          seven_day: { used_percentage: 12, resets_at: now + 4 * 86400 } } }) });
      await page.locator("#limit-list").getByText("37% used").waitFor({ timeout: 45000 });
      // Three seats with readings: one row each, the default one named by its organization and tier.
      await limitsCard.locator(".seat").getByText("Personal · Max").waitFor();
      await limitsCard.getByText(/^Statusline · /).waitFor();
      // With the mark at 30% every other folder is at or above it too, so the card says so plainly and keeps the steps.
      await page.evaluate(() => harbor.setThresholds([30]));
      await page.waitForFunction(() => document.getElementById("switch-why").textContent.includes(
        "All other Claude Code folders are at or above 30% too.")).catch(showCard);
      assert.deepEqual(await page.locator("#switch-to option").allTextContents(),
        ["side · Side · Pro · 30% used", "Personal · Max · 37% used", "team · no limit reading"]);
      assert.ok(await page.locator("#switch-command").isVisible());
      if (shots) await shootThemes(page, shots, "switch-full", "#switch", true);
      await page.evaluate(() => harbor.setThresholds([80, 95]));
      await switchCard.getByRole("heading", { name: "Switch to side" }).waitFor();
      if (shots) await shootThemes(page, shots, "limits", "#limits");
      const card = text => document.getElementById("statusline-state").textContent.includes(text);
      await page.waitForFunction(card, "last shared its limits");
      // A session billed to an API key shares no limits, so the card warns instead of claiming fresh ones.
      execFileSync("/bin/sh", ["-c", command], { input: JSON.stringify({ session_id: "smoke-key", cost: { total_cost_usd: 0.5 } }) });
      await page.waitForFunction(card, "ANTHROPIC_API_KEY", { timeout: 45000 });
      await page.locator("#limit-list").getByText("37% used").waitFor();
      await page.locator('a[href="#settings"]').first().click();
      await undo.click();
      await bridge.getByRole("button", { name: "Show real limits from the default Claude Code folder" }).waitFor();
      // The folder had no settings.json before, so Undo leaves none.
      assert.ok(!existsSync(settingsFile));
      await page.locator('a[href="#overview"]').first().click();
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
    // Each session names the app that started it, and the app filter narrows the list to one app.
    await page.locator("#sessions .chip.via", { hasText: "VS Code" }).waitFor();
    await page.locator("#sessions .chip.via", { hasText: "CLI" }).waitFor();
    const all = await page.locator("#sessions tr").count();
    await page.locator("#app-chips").getByRole("button", { name: "VS Code" }).click();
    await page.locator("#app-chips").getByRole("button", { name: "VS Code", pressed: true }).waitFor();
    const picked = await page.locator("#sessions tr").allTextContents();
    assert.ok(picked.length > 0 && picked.length < all && picked.every(row => row.includes("VS Code")));
    await page.locator("#app-chips").getByRole("button", { name: "All apps" }).click();
    await page.locator("#app-chips").getByRole("button", { name: "All apps", pressed: true }).waitFor();
    assert.equal(await page.locator("#sessions tr").count(), all);
    assert.ok(await page.locator("#sessions .logo.mask[style*='claude-code.svg']").count() > 0);
    if (shots) await page.screenshot({ path: path.join(shots, "activity.png"), fullPage: true });
    await page.locator('a[href="#budgets"]').first().click();
    await page.locator("#caps-empty").waitFor();
    await page.locator("#relay-calls-empty").waitFor();
    await page.locator("#plan-anthropic").fill("100");
    await page.locator("#plans-form button[type=submit]").click();
    // Relay setup collapses cleanly when unused; clicking Show setup reveals the base URLs and connect snippet.
    if (await page.locator("#relay-details").isHidden()) await page.locator("#relay-details-toggle").click();
    // The connect snippet follows the system, and the Windows tab gives PowerShell lines.
    const snippet = page.locator("#connect-snippet");
    assert.match(await snippet.textContent(), process.platform === "win32" ? /^\$env:OPENAI_BASE_URL="http/ : /^export OPENAI_BASE_URL=http/);
    await page.locator("[name=shell][value=windows]").check();
    assert.match(await snippet.textContent(), /^\$env:OPENAI_BASE_URL="http:\/\/127\.0\.0\.1:\d+\S*"\n\$env:ANTHROPIC_BASE_URL="http/);
    // A copy button says Copied in place at the same width, then turns back. The walk leaves the real clipboard alone.
    const copy = page.locator("[data-copy='connect-snippet']");
    const label = text => document.querySelector("[data-copy='connect-snippet']").textContent === text;
    const width = () => copy.evaluate(node => node.getBoundingClientRect().width);
    const before = await width();
    await page.evaluate(() => { document.execCommand = () => true; });
    await copy.click();
    await page.waitForFunction(label, "Copied");
    assert.equal(await width(), before);
    assert.equal(await page.locator("#status").textContent(), "Copied.");
    await page.waitForFunction(label, "Copy", { timeout: 5000 });
    assert.equal(await width(), before);
    if (shots) await page.screenshot({ path: path.join(shots, "budgets.png"), fullPage: true });
    // Suggestions: a card per tool with room left per seat, a main model and subagent verdict with lines to copy, a model
    // for each kind of work from the vendors' docs, and resets. Doc links would open the real browser, so none is clicked.
    await page.locator('a[href="#suggestions"]').first().click();
    const tools = page.locator("#suggest-tools");
    await tools.getByRole("heading", { name: "Claude Code" }).waitFor();
    await tools.getByRole("heading", { name: /^Codex/ }).waitFor();
    await tools.getByRole("heading", { name: /^Copilot CLI/ }).waitFor();
    assert.notEqual(await page.locator("#suggest-summary").textContent(), "Working out suggestions.");
    // Plan for opens on the folder with the most room, which need not be the default one, so the default folder's plan
    // is picked before its lines are read.
    const seatPick = page.locator("#sg-claude-seat");
    const seatNames = await seatPick.locator("option").allTextContents();
    const defaultSeat = seatNames.find(name => name.startsWith("Personal"));
    assert.ok(defaultSeat, `Plan for lists the default folder seat: ${seatNames.join(", ")}`);
    await seatPick.selectOption({ label: defaultSeat });
    assert.equal(await page.locator("#sg-claude-main").textContent(), "/model claude-sonnet-5-5");
    assert.equal(await page.locator("#sg-codex-main").textContent(), 'model = "gpt-6.2-sol"');
    // The prompt and the pins name the same versions as the table, and each row shows its version's list price.
    assert.match(await page.locator("#sg-claude-prompt").textContent(), /^Follow this model plan for the task below[\s\S]*\n- Research and search: haiku \(Haiku 5\.5\)\n[\s\S]*\nTask:$/);
    assert.equal(JSON.parse(await page.locator("#sg-claude-pins").textContent()).env.ANTHROPIC_DEFAULT_HAIKU_MODEL, "claude-haiku-5-5");
    assert.match(await page.locator("#sg-codex-prompt").textContent(), /\n- Research and search: gpt-6-luna, high effort\n/);
    assert.equal(await page.locator("#sg-codex-pins").count(), 0, "Codex takes full ids in a prompt, so it needs no pins.");
    // Copilot CLI spells ids with dots, and its prompt says where the AI credits limit stands.
    assert.equal(await page.locator("#sg-copilot-main").textContent(), "/model claude-sonnet-5.5");
    assert.match(await page.locator("#sg-copilot-prompt").textContent(), /\nMy AI credits limit is 25% used and resets [^\n]+\.\n[\s\S]*\n- Research and search: gpt-6-luna\n/);
    assert.equal(await page.locator("#sg-copilot-pins").count(), 0, "Copilot takes full ids in a prompt, so it needs no pins.");
    await page.locator("[aria-labelledby=sg-copilot-title] .roles").getByText("Prompts over 272K tokens: $0.20 in, $0.75 out").waitFor();
    await page.locator("[aria-labelledby=sg-copilot-title]").getByText(/^Copilot bills tokens in AI credits worth \$0\.01 each/).waitFor();
    // Copilot CLI has no account folders, so its one reading is this computer's.
    await page.locator("[aria-labelledby=sg-copilot-title] .seat").getByText("This computer").waitFor();
    // Its reset at the start of next month shows a date while it is six or more days away, never a weekday alone.
    const monthStart = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1);
    if (monthStart - Date.now() >= 6 * 86400000) {
      assert.doesNotMatch(await page.locator("[aria-labelledby=sg-copilot-title] .seat .note").first().textContent(), /Resets (Mon|Tue|Wed|Thu|Fri|Sat|Sun) /);
    }
    await page.locator("[aria-labelledby=sg-claude-title] .roles").getByText("$0.10 in, $0.50 out per 1M tokens").waitFor();
    await page.locator("[aria-labelledby=sg-claude-title] .roles").getByText("Prompts over 100K tokens: $0.50 in, $2.50 out").waitFor();
    await page.locator("[aria-labelledby=sg-codex-title] .roles").getByText("$8 in, $40 out per 1M tokens").waitFor();
    assert.match(await page.locator("#suggest-prices").textContent(), /^Prices per 1M tokens are API list prices for each exact version, from /);
    assert.ok(await page.locator("[aria-labelledby=sg-codex-title] [role=meter]").count() > 0, "Codex shows its room left.");
    for (const source of ["claude", "codex", "copilot"]) assert.equal(await page.locator(`[aria-labelledby=sg-${source}-title] .roles tbody tr`).count(), 4);
    await page.locator("[aria-labelledby=sg-claude-title] .roles").getByText("Usage Harbor's own mapping").waitFor();
    for (const link of await tools.locator("a[data-source]").all()) {
      assert.match(await link.getAttribute("href"), /^https:\/\/(code\.claude\.com\/docs\/|learn\.chatgpt\.com\/docs\/|docs\.github\.com\/en\/copilot\/)/);
      // A row's link has the day it was read beside it, and a window note says it right after the link.
      assert.match(await link.evaluate(a => a.nextSibling?.textContent ?? ""), /^(Checked |, checked )/);
    }
    await page.locator("[aria-labelledby=sg-claude-title]").getByText(/^Free resets, when offered, show in Settings > Usage on claude\.ai/).waitFor();
    await page.locator("[aria-labelledby=sg-codex-title]").getByText("Banked resets show here once the Codex check is on in Sources and settings.").waitFor();
    await page.locator("[aria-labelledby=sg-copilot-title]").getByText(/^Copilot's allowance comes back at the monthly reset\./).waitFor();
    // Copy works from the keyboard on a line drawn after load, and a refresh keeps focus on the same button.
    // Each Copy button names its tool and line, since a screen reader's list of buttons shows no card around them.
    await tools.getByRole("button", { name: "Copy the Codex line for research and search" }).focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector("[data-copy='sg-codex-role-0']").textContent === "Copied");
    assert.equal(await page.locator("#status").textContent(), "Copied.");
    await tools.getByRole("button", { name: "Copy the Claude Code prompt" }).click();
    await page.waitForFunction(() => document.querySelector("[data-copy='sg-claude-prompt']").textContent === "Copied");
    await page.locator("[data-copy='sg-claude-role-2']").focus();
    await page.evaluate(() => refresh());
    assert.equal(await page.evaluate(() => document.activeElement.dataset.copy), "sg-claude-role-2", "A refresh must not take focus off Copy.");
    if (shots) await page.screenshot({ path: path.join(shots, "suggestions.png"), fullPage: true });
    const claudeCard = page.locator("[aria-labelledby=sg-claude-title]");
    const lead = claudeCard.locator(".answer .mid");
    // The card names the plan of the account it plans for.
    const planName = claudeCard.locator(".card-head > .note");
    assert.equal(await planName.textContent(), "Max plan");
    // A folder other than the default one starts Claude Code there through its folder variable, in either shell. The
    // walk picks the shell in other views, so each form is drawn here and the walk's choice goes back after.
    const side = seatNames.find(name => name.startsWith("side "));
    if (side) {
      await seatPick.selectOption({ label: side });
      const run = "claude --model claude-sonnet-5-5";
      const sideDir = path.join(home, ".claude-side");
      const forms = { windows: `& { $old = $env:CLAUDE_CONFIG_DIR; try { $env:CLAUDE_CONFIG_DIR = '${sideDir}'; ${run} } finally { $env:CLAUDE_CONFIG_DIR = $old } }`,
        posix: process.platform === "win32" ? `CLAUDE_CONFIG_DIR='${sideDir}' ${run}` : `CLAUDE_CONFIG_DIR=~/'.claude-side' ${run}` };
      const walkShell = await page.evaluate(() => shell);
      for (const [form, line] of Object.entries(forms)) {
        await page.evaluate(value => { shell = value; renderSuggestions(); }, form);
        assert.equal(await page.locator("#sg-claude-main").textContent(), line);
      }
      await page.evaluate(value => { shell = value; renderSuggestions(); }, walkShell);
    }
    // The work seat is past the first alert mark, so its plan leads with that limit. It then starts Claude Code in the
    // folder the answer names, the one under the mark with the most room, or moves to Haiku 5.5 in the work folder when no
    // other folder has a reading.
    await seatPick.selectOption({ label: "work · Acme · Standard" });
    await lead.getByText(/^The 5 hour limit is 96% used and resets at /).waitFor();
    assert.equal(await planName.textContent(), "Standard plan");
    assert.ok(!(await page.locator("#view-suggestions").textContent()).includes("@example.com"), "Suggestions must not show an email.");
    const roomy = /Switch to the (\w+) folder/.exec(await lead.textContent())?.[1];
    const start = await page.locator("#sg-claude-main").textContent();
    if (roomy === "default") assert.equal(start, "claude --model claude-sonnet-5-5");
    else assert.match(start, new RegExp(`\\.claude-${roomy ?? "work"}'.* claude --model claude-${roomy ? "sonnet" : "haiku"}-5-5\\b`));
    await claudeCard.getByText(/^Run it in a terminal from your project's folder\./).waitFor();
    if (shots) await page.screenshot({ path: path.join(shots, "suggestions-seat.png"), fullPage: true });
    await page.locator('a[href="#overview"]').first().click();
    await page.waitForFunction(() => document.getElementById("plan-ratio").textContent.trim() !== "");
    await page.locator('a[href="#settings"]').first().click();
    await page.locator("#sources").getByText("Claude Code").waitFor();
    // Accounts list each found folder with its account, the email only here, and offer the folder not yet added.
    const accounts = page.locator("#account-list");
    await accounts.getByText("smoke@example.com · Acme · Standard · Member").waitFor();
    await accounts.getByText("smoke@example.com · Personal · Max · Member").waitFor();
    assert.equal(await page.locator("#codex-check").isChecked(), false);
    assert.match(await page.locator("#codex-check-state").textContent(), /^Off\./);
    assert.ok(await page.locator("#codex-check-now").isDisabled());
    assert.ok(await page.locator("#settings-survey").isVisible(), "General offers the fit survey.");
    if (shots) await shootThemes(page, shots, "settings", "#accounts");
    // A refresh that changes no account keeps the list, so keyboard focus stays on Add.
    await accounts.getByRole("button", { name: /Add the work/ }).focus();
    await page.evaluate(() => refresh());
    assert.match(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), /^Add the work/, "A refresh must not take focus off Add.");
    await accounts.getByRole("button", { name: /Add the work/ }).click();
    await accounts.locator("li", { hasText: "Acme" }).getByText("Read", { exact: true }).waitFor();
    // The Add folder sheet lists every tool the main process takes folders for.
    const folderSources = await page.evaluate(() => harbor.state(30).then(state => state.folderSources));
    assert.deepEqual(await page.locator("#folder-tool option").evaluateAll(options => options.map(option => option.value)), folderSources);
    assert.ok(folderSources.length >= 6);
    // Add folder opens a modal sheet on the tool field. Tab stays inside, and Escape returns focus to the button.
    await page.locator("#add-folder").click();
    await page.locator("#folder-sheet[open]").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), "folder-tool");
    for (let i = 0; i < 5; i++) await page.keyboard.press("Tab");
    assert.ok(await page.evaluate(() => document.getElementById("folder-sheet").contains(document.activeElement)), "Tab left the sheet");
    await page.keyboard.press("Escape");
    await page.locator("#folder-sheet").waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => document.activeElement.id), "add-folder");
    assert.match(await page.locator("#trademarks").textContent(), /belong to their owners/);
    if (shots) await page.screenshot({ path: path.join(shots, "settings.png"), fullPage: true });

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(420, 900));
    await page.waitForFunction(() => window.innerWidth < 440);
    // A tab change morphs, so each narrow shot waits for its view transition to finish instead of catching two views blended.
    await page.evaluate(() => {
      const start = document.startViewTransition.bind(document);
      document.startViewTransition = update => (window.lastMorph = start(update));
    });
    for (const view of ["overview", "activity", "suggestions", "compare", "planner", "budgets", "settings"]) {
      await page.locator(`a[href="#${view}"]`).first().click();
      await page.locator(`#view-${view}`).waitFor();
      await page.evaluate(() => window.lastMorph?.finished.catch(() => {}));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${view} overflows at 420 px`);
      if (shots) await page.screenshot({ path: path.join(shots, `narrow-${view}.png`), fullPage: true });
    }
    // The settings view is still open at 420 px. Long SSH output and server names must wrap inside their own rows.
    const [diagnosticFits, hintFits] = await page.evaluate(() => {
      const error = document.getElementById("server-error");
      error.textContent = "The test failed: " + "W".repeat(200);
      showServerSteps([{ text: "If the server uses a different name, type name@" + "W".repeat(63) + ".example.test." }]);
      const fits = [error, document.querySelector("#server-steps li")].map(node => node.scrollWidth <= node.clientWidth);
      error.textContent = "";
      showServerSteps(null);
      return fits;
    });
    assert.ok(diagnosticFits, "The SSH diagnostic overflows at 420 px.");
    assert.ok(hintFits, "The SSH user-name hint overflows at 420 px.");
    // The collapsed switch card, closed and opened, fits at 420 px too.
    await page.locator('a[href="#overview"]').first().click();
    await collapse();
    for (const step of ["collapsed", "opened"]) {
      if (step === "opened") await switchOpen.click();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `The ${step} switch card overflows at 420 px`);
      if (shots) await switchCard.screenshot({ path: path.join(shots, `narrow-switch-${step}.png`) });
    }
    await switchOpen.click();
    await uncollapse();
    // Overview, Activity and a project's plan in both themes, in a viewport tall enough to hold each view.
    if (shots) {
      // A tab change morphs, so each shot waits for its view.
      const shot = async (name, view) => {
        await page.locator(`#view-${view}`).waitFor();
        await page.screenshot({ path: path.join(shots, name + ".png"), animations: "disabled" });
      };
      for (const theme of ["light", "dark"]) {
        await page.evaluate(value => harbor.setSetting("theme", value), theme);
        // Playwright pins Electron pages to light, so the page follows the setting through its emulation.
        await page.emulateMedia({ colorScheme: theme });
        await page.waitForFunction(dark => matchMedia("(prefers-color-scheme: dark)").matches === dark, theme === "dark");
        // The setting redraws the window, and new marks need a moment to paint.
        await page.waitForTimeout(1000);
        await page.setViewportSize({ width: 1240, height: 1900 });
        await page.locator('a[href="#overview"]').first().click();
        await shot(`overview-${theme}`, "overview");
        await page.locator('a[href="#activity"]').first().click();
        await shot(`activity-${theme}`, "activity");
        await page.locator('a[href="#suggestions"]').first().click();
        await page.locator("#view-suggestions").waitFor();
        await page.screenshot({ path: path.join(shots, `suggestions-${theme}.png`), fullPage: true, animations: "disabled" });
        await page.setViewportSize({ width: 1240, height: 860 });
        await page.locator('a[href="#overview"]').first().click();
        await page.locator("#projects .row-link").first().click();
        await page.locator("#sheet .plan-card").first().waitFor();
        await shot(`project-${theme}`, "overview");
        await page.keyboard.press("Escape");
        await page.locator("#sheet").waitFor({ state: "hidden" });
      }
      await page.evaluate(() => harbor.setSetting("theme", "system"));
    }
    // Shot last, so its theme changes touch no check above.
    if (shots) await shootThemes(page, shots, "update-banner", "#update", true);
    // The fit survey prompt, checked last because it shows only once no newer release is known.
    await page.evaluate(() => harbor.setSetting("checkUpdates", false));
    await page.locator("#survey").getByRole("button", { name: "Answer on GitHub" }).waitFor();
    assert.ok(await page.locator("#update").isHidden());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "The survey prompt overflows.");
    if (shots) await shootThemes(page, shots, "survey-prompt", "#survey", true);
    await page.locator("#survey").getByRole("button", { name: "Not now" }).click();
    await page.locator("#survey").waitFor({ state: "hidden" });
    await page.evaluate(() => refresh());
    assert.ok(await page.locator("#survey").isHidden(), "Not now hides the survey prompt for good.");
    assert.equal(JSON.parse(readFileSync(path.join(profile, "settings.json"), "utf8")).surveyDismissed, true);
    // The README overview, taken once no banner or survey shows. The macOS command keeps the temp folder out of the picture.
    if (shots) {
      // The last action's status line has nothing to do with the pictures.
      await page.evaluate(() => say(""));
      await page.locator('a[href="#overview"]').first().click();
      await page.locator("[name=switch-shell][value=posix]").check();
      // The shot ends just under the window card, so no card is cut in half.
      await page.setViewportSize({ width: 1240, height: 1900 });
      const bottom = await page.locator("#window-use").evaluate(node => node.getBoundingClientRect().bottom + scrollY);
      await page.setViewportSize({ width: 1240, height: Math.ceil(bottom) + 12 });
      await shootThemes(page, shots, "readme-overview", "body");
      // The README Suggestions shot ends under the first tool's table of models, so no card is cut mid row.
      await page.locator('a[href="#suggestions"]').first().click();
      const models = page.locator("#suggest-tools .card.suggest").first().locator("table");
      await models.waitFor();
      await page.setViewportSize({ width: 1240, height: 1900 });
      const end = await models.evaluate(node => node.getBoundingClientRect().bottom + scrollY);
      await page.setViewportSize({ width: 1240, height: Math.ceil(end) + 12 });
      await shootThemes(page, shots, "readme-suggestions", "body");
    }
    for (const width of [610, 700, 760]) {
      await page.setViewportSize({ width, height: 900 });
      const links = await page.getByRole("navigation", { name: "Main" }).getByRole("link").evaluateAll(nodes =>
        nodes.map(node => node.getBoundingClientRect().toJSON()));
      assert.equal(links.length, 7, `All seven navigation links must be visible at ${width} px`);
      assert.equal(new Set(links.map(link => link.top)).size, 1, `Navigation wraps at ${width} px`);
      assert.ok(links.every(link => link.left >= 0 && link.right <= width), `Navigation overflows at ${width} px`);
    }
    assert.deepEqual(problems, []);

    // On macOS and Windows, closing the window keeps the app and its relay running in the menu bar or tray.
    if (process.platform !== "linux") {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
      assert.equal((await fetch(relay)).status, 401);
    }
    console.log("PASS Electron first launch, log import, cost, plan limits per seat, switch card full and collapsed, accounts, statusline bridge, relay credentials, via chips, app filter, project plan sheet, suggestions, tool icons, scope morph, handoff strip, every view at two widths");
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
