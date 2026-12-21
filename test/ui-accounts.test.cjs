"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const { page, APP } = require("./page.cjs");
const { LIMIT_SOURCES } = require("../desktop/sources.cjs");
// app.js run against the stand-in page, so a test drives the code the window runs.
const load = () => { const stub = page(); vm.runInNewContext(APP, stub.window, { filename: "app.js" }); return { ...stub, app: stub.window.app }; };

// Static guards for the accounts and switch parts of the window. The smoke test drives them in Electron.
const read = file => readFileSync(join(__dirname, "..", "desktop", file), "utf8");
const html = read("index.html");
const js = read("app.js");

test("the Add folder sheet takes its tools from the state, not a fixed list", () => {
  assert.match(html, /<select id="folder-tool"><\/select>/);
  assert.match(js, /state\.folderSources/);
});

test("the switch card only shows a command and copies a session on a click", () => {
  assert.match(html, /id="switch"[^>]*hidden/);
  assert.match(html, /data-copy="switch-command"/);
  // copySession is called from one place, the click handler of its button.
  assert.equal(js.match(/harbor\.copySession\(/g).length, 1);
  assert.match(js, /get\("switch-copy"\)\.addEventListener\("click"[\s\S]{0,400}harbor\.copySession\(/);
});

// switchOffers read out of app.js with what it needs, so the test runs the code the window runs.
const pick = pattern => js.match(pattern)[0];
const offerCode = [/const SWITCH_TOOLS = .*;/, /const thresholdsOf = .*;/, /const seatHome = .*;/,
  /const seatUse = .*;/, /function homeUse\(kind, home\) \{[\s\S]*?\n\}/, /function switchOffers\(\) \{[\s\S]*?\n\}/].map(pick).join("\n") + "\nswitchOffers();";
const offersFor = (state, switchFrom = null) => vm.runInNewContext(offerCode, { state: { limitSources: LIMIT_SOURCES, ...state }, switchFrom });
const folder = (kind, label, seat) => ({ id: `${kind}-${label}`, kind, label, isDefault: label === "default", found: true, seats: seat ? [{ seat }] : [] });
const reading = (seat, usedPercent) => ({ seat, windows: [{ name: "5 hour", usedPercent }] });
const brief = offers => offers.map(({ kind, used, from, targets, urgent }) => [kind, used, from?.label, targets.map(home => home.label), urgent]);

test("the switch card stays reachable for every tool with two or more found folders", () => {
  const claude = [folder("claude", "default", "s-home"), folder("claude", "two", "s-two"), folder("claude", "three", "s-three")];
  const below = { accounts: claude, limits: { claude: { bySeat: [reading("s-home", 30), reading("s-two", 40), reading("s-three", 62)] } } };
  // All below the first mark: a collapsed offer from the busiest seat to the other two folders.
  assert.deepEqual(brief(offersFor(below)), [["claude", 62, "three", ["default", "two"], false]]);
  // One seat at the mark: the full card, from that seat.
  below.limits.claude.bySeat[1] = reading("s-two", 91);
  assert.deepEqual(brief(offersFor(below)), [["claude", 91, "two", ["default", "three"], true]]);
  // A mark of the person's own choosing counts, and no mark at all keeps the card collapsed.
  assert.equal(offersFor({ ...below, settings: { alertThresholds: [95] } })[0].urgent, false);
  assert.equal(offersFor({ ...below, settings: { alertThresholds: [] } })[0].urgent, false);
  // One found folder, or a second one added by hand that main refuses as a target, gives no offer.
  assert.deepEqual(offersFor({ accounts: [claude[0]], limits: below.limits }), []);
  assert.deepEqual(offersFor({ accounts: [claude[0], { ...claude[1], found: false }], limits: below.limits }), []);
  // Codex with two folders gets an offer from its seatless log reading, which is the default folder's.
  const codex = [folder("codex", "default"), folder("codex", "work")];
  assert.deepEqual(brief(offersFor({ accounts: codex, limits: { codex: { bySeat: [reading(null, 42)] } } })), [["codex", 42, "default", ["work"], false]]);
  // No reading yet: the default folder stands in and the offer is still there.
  assert.deepEqual(brief(offersFor({ accounts: codex, limits: {} })), [["codex", null, "default", ["work"], false]]);
  // Both tools: each is offered, the busiest first, so the card opens for the one near its limit.
  const both = offersFor({ accounts: [...claude, ...codex], limits: { ...below.limits, codex: { bySeat: [reading(null, 97)] } } });
  assert.deepEqual(both.map(({ kind, urgent }) => [kind, urgent]), [["codex", true], ["claude", true]]);
  // Gemini CLI has no limit reading, so its offer starts from the default folder, stays collapsed and comes last.
  const gemini = [folder("gemini", "default"), folder("gemini", "work"), { ...folder("gemini", "hand"), found: false }];
  const all = offersFor({ accounts: [...claude, ...codex, ...gemini], limits: below.limits });
  assert.deepEqual(brief(all).at(-1), ["gemini", null, "default", ["work"], false]);
  assert.deepEqual(all.map(({ kind, limited }) => [kind, limited]), [["claude", true], ["codex", true], ["gemini", false]]);
  // No default folder, as when every Gemini CLI folder has a name of its own: the first one found stands in.
  assert.deepEqual(brief(offersFor({ accounts: [folder("gemini", "one"), folder("gemini", "two")], limits: {} })), [["gemini", null, "one", ["two"], false]]);
  // A reading whose seat no folder has still names no folder to leave.
  assert.deepEqual(brief(offersFor({ accounts: [folder("claude", "one", "s-one"), folder("claude", "two", "s-two")], limits: { claude: { bySeat: [reading("s-gone", 50)] } } })),
    [["claude", 50, undefined, ["one", "two"], false]]);
});

test("switch targets carry their room and the one with the most room comes first", () => {
  const homes = [folder("claude", "default", "s-home"), folder("claude", "two", "s-two"), folder("claude", "three", "s-three"), folder("claude", "four", "s-four")];
  const room = (...used) => offersFor({ accounts: homes, limits: { claude: { bySeat: used.map((u, i) => u === null ? null : reading(homes[i].seats[0].seat, u)).filter(Boolean) } } })[0];
  const order = offer => offer.targets.map(home => [home.label, home.used]);
  // From two at 96%: below the mark lowest first, then no reading, then at or above the mark.
  let offer = room(85, 96, 30, null);
  assert.deepEqual(order(offer), [["three", 30], ["four", null], ["default", 85]]);
  assert.equal(offer.full, false);
  // A folder with no reading is not known to be full, so it still comes before one past the mark.
  offer = room(85, 96, 90, null);
  assert.deepEqual(order(offer), [["four", null], ["default", 85], ["three", 90]]);
  assert.equal(offer.full, false);
  // Every other folder at or above the mark: the offer says so and keeps its targets.
  offer = room(85, 96, 90, 81);
  assert.deepEqual([order(offer), offer.full, offer.first], [[["four", 81], ["default", 85], ["three", 90]], true, 80]);
  // Two folders on one login share a seat, so both carry its reading.
  const shared = offersFor({ accounts: [homes[0], { ...homes[1], seats: [{ seat: "s-home" }] }, homes[2]],
    limits: { claude: { bySeat: [reading("s-home", 70), reading("s-three", 20)] } } })[0];
  assert.deepEqual([shared.from.label, order(shared)], ["default", [["three", 20], ["two", 70]]]);
});

// Two folders signed in to the same organization and email carry the same login, which main sends as a hash. Their
// limits and their spend limit are shared, so one is no target for the other.
const login = (home, hash) => ({ ...home, login: hash });

test("a folder with the same login as the one being left is no switch target, and one with another login or none still is", () => {
  const work = login(folder("claude", "work", "s-work"), "L1"), red = login(folder("claude", "red", "s-work"), "L1");
  const blue = login(folder("claude", "blue", "s-blue"), "L2");
  const state = accounts => ({ accounts, limits: { claude: { bySeat: [reading("s-work", 100), reading("s-blue", 20)] } } });
  // Work at 100%, red on the same seat and login, blue in another organization: only blue is offered, and the offer stays urgent.
  assert.deepEqual(brief(offersFor(state([work, red, blue]))), [["claude", 100, "work", ["blue"], true]]);
  // Leaving red works the same way, with the three-folder picker.
  assert.deepEqual(brief(offersFor(state([work, red, blue]), "claude-red")), [["claude", 100, "red", ["blue"], true]]);
  // The same organization with another email is another login, so it is a target.
  assert.deepEqual(brief(offersFor(state([work, login(red, "L3")]))), [["claude", 100, "work", ["red"], true]]);
  // An unknown login on either side keeps today's offer.
  assert.deepEqual(brief(offersFor(state([work, login(red, null)]))), [["claude", 100, "work", ["red"], true]]);
  assert.deepEqual(brief(offersFor(state([login(work, null), login(red, null)]))), [["claude", 100, "work", ["red"], true]]);
  assert.deepEqual(brief(offersFor(state([login(work, null), red]))), [["claude", 100, "work", ["red"], true]]);
  assert.deepEqual(brief(offersFor(state([work, folder("claude", "red", "s-work")]))), [["claude", 100, "work", ["red"], true]]);
  // Only same-login folders left: the offer stays with no target, so the card can say why.
  assert.deepEqual(brief(offersFor(state([work, red]))), [["claude", 100, "work", [], true]]);
  // Another tool that still has a target is the one offered.
  const codex = [folder("codex", "default"), folder("codex", "work")];
  assert.deepEqual(brief(offersFor({ ...state([work, red]), accounts: [work, red, ...codex], limits: { claude: state([]).limits.claude, codex: { bySeat: [reading(null, 40)] } } })),
    [["codex", 40, "default", ["work"], false]]);
});

test("the card says the other folder has the same account, offers nothing to switch to, and offers blue once there is one", async () => {
  const { app, get, harbor } = load();
  let asked = 0;
  harbor.switchCommand = async input => { asked++; return { session: { id: "s1", at: new Date().toISOString() }, posix: `resume in ${input.toId}`, powershell: "" }; };
  const work = login(folder("claude", "work", "s-work"), "L1"), red = login(folder("claude", "red", "s-work"), "L1");
  const blue = login(folder("claude", "blue", "s-blue"), "L2");
  const shown = async (accounts, updatedAt) => { app.state = { accounts, updatedAt, limits: { claude: { bySeat: [reading("s-work", 100), reading("s-blue", 20)] } } }; app.renderSwitch(); await tick(); };
  await shown([work, red], "t1");
  const same = "The other Claude Code folder uses the same account, so switching will not give more room.";
  assert.deepEqual([get("switch").hidden, get("switch-title").textContent, get("switch-why").textContent], [false, "Continue in another folder", same]);
  assert.deepEqual(["switch-open", "switch-leave", "switch-pick", "switch-more"].map(id => get(id).hidden), [true, true, true, true]);
  assert.equal(asked, 0);
  // Three folders on one login: the same sentence, in the plural.
  await shown([work, red, login(folder("claude", "pink", "s-work"), "L1")], "t2");
  assert.equal(get("switch-why").textContent, "The other Claude Code folders use the same account, so switching will not give more room.");
  assert.equal(asked, 0);
  // A folder in another organization comes back as the one target, and the card is the urgent switch card again.
  await shown([work, red, blue], "t3");
  assert.deepEqual([get("switch-title").textContent, get("switch-to").children.map(option => option.value), get("switch-command").textContent],
    ["Switch to blue", ["claude-blue"], "resume in claude-blue"]);
  assert.deepEqual(["switch-leave", "switch-pick", "switch-more"].map(id => get(id).hidden), [false, false, false]);
});

test("with three or more folders the person picks the folder to leave, and the targets drop it and rank by room", async () => {
  const homes = [folder("claude", "default", "s-home"), folder("claude", "two", "s-two"), folder("claude", "three", "s-three")];
  const state = { accounts: homes, limits: { claude: { bySeat: [reading("s-home", 91), reading("s-two", 30), reading("s-three", 50)] } } };
  const order = offer => [offer.from.label, offer.targets.map(home => [home.label, home.used])];
  // Unpicked, the busiest folder is left. Picking two leaves two, and default, past the mark, comes after three.
  assert.deepEqual(order(offersFor(state)[0]), ["default", [["two", 30], ["three", 50]]]);
  assert.deepEqual(order(offersFor(state, "claude-two")[0]), ["two", [["three", 50], ["default", 91]]]);
  // With two folders a pick is ignored, so the card works as before.
  assert.deepEqual(order(offersFor({ ...state, accounts: homes.slice(0, 2) }, "claude-two")[0]), ["default", [["two", 30]]]);
  // An added Codex folder's reading sits under its seat, so it ranks like any other folder.
  const codex = [folder("codex", "default"), folder("codex", "work", "c-work"), folder("codex", "lab", "c-lab")];
  assert.deepEqual(order(offersFor({ accounts: codex, limits: { codex: { bySeat: [reading(null, 92), reading("c-work", 60), reading("c-lab", 20)] } } })[0]),
    ["default", [["lab", 20], ["work", 60]]]);

  // On the card: the From select shows with three folders, its pick drives the To options and the command.
  const { app, get, harbor } = load();
  harbor.switchCommand = async input => ({ session: { id: "s1", at: new Date().toISOString() }, posix: `${input.fromId} to ${input.toId}`, powershell: "" });
  app.state = { ...state, updatedAt: "t1" };
  app.renderSwitch();
  await tick();
  const leave = get("switch-from");
  const values = select => select.children.map(option => option.value);
  assert.deepEqual([get("switch-leave").hidden, leave.value, values(get("switch-to")), get("switch-to-name").textContent], [false, "claude-default", ["claude-two", "claude-three"], "To"]);
  leave.value = "claude-two";
  leave.listeners.change[0]({ target: leave });
  await tick();
  assert.deepEqual([values(get("switch-to")), get("switch-to").value, get("switch-command").textContent], [["claude-three", "claude-default"], "claude-three", "claude-two to claude-three"]);
  // Two folders: no From select, and the picker keeps its old name.
  app.state = { ...state, accounts: homes.slice(0, 2), updatedAt: "t2" };
  app.renderSwitch();
  await tick();
  assert.deepEqual([get("switch-leave").hidden, get("switch-to-name").textContent, get("switch-command").textContent], [true, "Folder", "claude-default to claude-two"]);
});

test("a collapsed switch card opens from a real button that says whether it is open", () => {
  assert.match(html, /<button type="button" class="btn small" id="switch-open" aria-expanded="false" aria-controls="switch-leave switch-pick switch-more" hidden>/);
  assert.match(html, /<label class="field" id="switch-pick">/);
  // The strip, the command, the warnings and the copy button sit inside what the button opens.
  const more = html.slice(html.indexOf('<div id="switch-more">'), html.indexOf("</section>", html.indexOf('<div id="switch-more">')));
  for (const id of ["switch-flow", "switch-command", "switch-cross", "switch-notes", "switch-copy"]) assert.match(more, new RegExp(`id="${id}"`), id);
  assert.match(js, /toggle\.setAttribute\("aria-expanded", String\(open\)\)/);
  assert.match(js, /get\("switch-open"\)\.addEventListener\("click"/);
});

test("the limits card names seats without the email", () => {
  const names = js.slice(js.indexOf("const homeTitle"), js.indexOf("function seatRow"));
  assert.ok(names.length > 0);
  assert.doesNotMatch(names, /email/);
});

test("Claude shows each seat's tier as its plan, and each bridge control names its folder", () => {
  const cut = (from, to) => js.slice(js.indexOf(from), js.indexOf(to, js.indexOf(from)));
  const code = [cut("const capital", "\n// Short age"), cut("const seatHome", "\n// Folder label"), cut("const bridgeFolder", "\n// One control")].join("\n");
  // Three Claude folders, one with no login yet, and a Codex home.
  const state = { accounts: [
    { kind: "claude", label: "default", isDefault: true, seats: [{ seat: "h1", seatTier: "max" }] },
    { kind: "claude", label: "work", isDefault: false, seats: [{ seat: "h2", seatTier: "standard" }] },
    { kind: "claude", label: "lab", isDefault: false, seats: [] },
    // As Claude Code writes them: a personal plan only as the organization type, a Team seat as team_standard.
    { kind: "claude", label: "own", isDefault: false, seats: [{ seat: "h3", seatTier: null, orgType: "claude_max" }] },
    { kind: "claude", label: "team", isDefault: false, seats: [{ seat: "h4", seatTier: "team_standard", orgType: "claude_team" }] },
    { kind: "codex", label: "default", isDefault: true, seats: [] }] };
  const run = expression => JSON.parse(vm.runInNewContext(`${code}\nJSON.stringify(${expression})`, { state }));
  assert.deepStrictEqual(run(`[planLabel("claude", { plan: null, seat: "h1" }), planLabel("claude", { plan: null, seat: "h2" }),
    planLabel("claude", { kind: "estimate", plan: null }), planLabel("claude", { plan: null, seat: "gone" }), planLabel("codex", { plan: "pro" }),
    planLabel("codex", { plan: null }), planLabel("claude", undefined)]`),
  ["Max plan", "Standard plan", "Max plan", "", "Pro plan", "", "Max plan"]);
  assert.deepStrictEqual(run(`[planLabel("claude", { plan: null, seat: "h3" }), planLabel("claude", { plan: null, seat: "h4" }),
    tierName({ seatTier: "enterprise_premium" }), tierName({ orgType: "claude_pro" }), tierName({}), tierName(undefined)]`),
  ["Max plan", "Team Standard plan", "Enterprise Premium", "Pro", null, null]);
  assert.deepStrictEqual(run(`[bridgeName({ isDefault: true, label: "default", installed: false }), bridgeName({ isDefault: false, label: "work", installed: true }),
    bridgeName({ isDefault: false, label: "lab", installed: false })]`), ["Show real limits from the default Claude Code folder",
    "Undo the limits line in the work Claude Code folder", "Show real limits from the lab Claude Code folder"]);
  // Both plan labels go through the helper. The Suggestions card names the planned account's plan, not the default one's.
  assert.equal(js.match(/planLabel\(/g).length, 3);
  assert.match(js, /planLabel\(tool\.source, plan\.seat && plan\.seat !== limit\?\.seat \? \{ seat: plan\.seat \} : limit\)/);
});

test("Sources and settings starts every path at ~", () => {
  const settings = js.slice(js.indexOf("function renderSettings"), js.indexOf("function renderThresholds"));
  assert.ok(settings.length > 0);
  // Every folder shown in code type goes through tilde, so a screenshot never carries the user name.
  const folders = [...settings.matchAll(/el\("code", null, ([^)]*\b(?:path|dir|roots)\b[^)]*)\)/g)];
  assert.ok(folders.length >= 3);
  for (const match of folders) assert.match(match[1], /^tilde\(/, match[0]);
});

// The switch card itself, run on a stand-in page: three Claude Code folders, the default one past the first mark.
const tick = () => new Promise(done => setTimeout(done, 5));
const cardState = (three, updatedAt) => ({ accounts: [folder("claude", "default", "s-home"), folder("claude", "two", "s-two"), folder("claude", "three", "s-three")],
  limits: { claude: { bySeat: [reading("s-home", 91), reading("s-two", 30), reading("s-three", three)] } }, updatedAt });

test("the folder picker and the command stay on the same folder when the picked one stops being a target", async () => {
  const { app, get, document, harbor } = load();
  harbor.switchCommand = async input => ({ session: { id: "s1", at: new Date().toISOString() }, posix: `resume in ${input.toId}`, powershell: "" });
  const shown = async state => { app.state = state; app.renderSwitch(); await tick(); return [get("switch-to").value, get("switch-command").textContent]; };
  await shown(cardState(40, "t1"));
  // The person picks three and the picker keeps the focus, so its options are left alone on later redraws.
  const select = get("switch-to");
  document.activeElement = select;
  select.value = "claude-three";
  select.listeners.change[0]({ target: select });
  assert.deepEqual(await shown(cardState(40, "t2")), ["claude-three", "resume in claude-three"]);
  // Three is now the busiest seat, so it is the folder being left and the command goes to two. The picker follows.
  assert.deepEqual(await shown(cardState(96, "t3")), ["claude-two", "resume in claude-two"]);
});

test("a copy that ends after the card moved on to a newer session does not mark that session as copied", async () => {
  const { app, get, harbor } = load();
  let session = "session-a";
  let finish;
  harbor.switchCommand = async () => ({ session: { id: session, at: new Date().toISOString() }, posix: `resume ${session}`, powershell: "" });
  harbor.copySession = input => new Promise(done => { finish = () => done({ copied: `/copied/${input.sessionId}.jsonl` }); });
  const shown = async updatedAt => { app.state = cardState(40, updatedAt); app.renderSwitch(); await tick(); };
  const copy = () => get("switch-copy").listeners.click[0]({ currentTarget: get("switch-copy") });
  await shown("t1");
  let click = copy();
  // An import brings a newer session of the same folder before the copy of the first one ends.
  session = "session-b";
  await shown("t2");
  finish();
  await click;
  assert.deepEqual([get("switch-command").textContent, get("switch-copied").textContent, app.switchFlow], ["resume session-b", "", "open"]);
  // A copy of the session the card still shows is kept on it.
  click = copy();
  finish();
  await click;
  assert.deepEqual([get("switch-copied").textContent, app.switchFlow], ["Copied the session file to /copied/session-b.jsonl.", "done"]);
});


test("release notice setup actions require usable controls and never select a private target", () => {
  const available = js.match(/function newFeatureAvailable\(id\) \{[\s\S]*?\n\}/)[0];
  const nav = js.match(/function showSettings\(\) \{[\s\S]*?\n\}/)[0];
  const open = js.match(/function openNewFeature\(id\) \{[\s\S]*?\n\}/)[0];
  const nodes = new Map();
  const clicks = [], focus = [], pickers = [];
  for (const id of ["provider-status", "digest-auto", "phone-interface", "account-list", "codex-check"]) {
    nodes.set(id, { checked: false, disabled: false, click: () => clicks.push(id), scrollIntoView() {}, focus: () => focus.push(id), showPicker: () => pickers.push(id) });
  }
  const location = {};
  const history = { pushState(_state, _title, url) { location.hash = url; } };
  const context = { state: { accounts: [], statusline: { folders: [] }, phoneInterfaces: [] },
    document: { getElementById: id => nodes.get(id) }, location, history, route() {} };
  vm.runInNewContext(available + "\n" + nav + "\n" + open, context);
  for (const id of ["account-list", "phone-interface"]) assert.equal(context.newFeatureAvailable(id), false);
  context.openNewFeature("account-list");
  context.openNewFeature("phone-interface");
  assert.deepEqual(focus, []);
  context.state.accounts = [{ kind: "codex", found: true, added: true }];
  context.state.phoneInterfaces = [{ name: "fixture" }];
  for (const id of ["account-list", "phone-interface"]) assert.equal(context.newFeatureAvailable(id), true);
  context.openNewFeature("account-list");
  context.openNewFeature("phone-interface");
  context.openNewFeature("provider-status");
  context.openNewFeature("digest-auto");
  assert.deepEqual(focus, ["account-list", "phone-interface"]);
  assert.deepEqual(pickers, ["phone-interface"]);
  assert.deepEqual(clicks, ["provider-status", "digest-auto"]);
  nodes.get("provider-status").checked = true;
  assert.equal(context.newFeatureAvailable("provider-status"), false);
  context.openNewFeature("provider-status");
  assert.deepEqual(clicks, ["provider-status", "digest-auto"]);
  nodes.delete("digest-auto");
  assert.equal(context.newFeatureAvailable("digest-auto"), false);
  assert.equal(context.location.hash, "#settings");
});

test("release notice gives add-on instructions and routes missing prerequisites without changing settings", () => {
  const css = readFileSync(join(__dirname, "..", "desktop", "app.css"), "utf8").replace(/\r\n/g, "\n");
  assert.match(html, /<section id="whats-new" class="card whats-new"[^>]*>[\s\S]*?<button type="button" class="btn small" id="whats-new-dismiss">Got it<\/button>/);
  assert.match(html, /Editor add-ons[\s\S]*?<a class="btn small" href="https:\/\/github\.com\/Arittra-Bag\/UsageHarbor#editor-add-ons" data-source aria-label="Setup guide for the VS Code and GNOME add-ons">Setup guide<\/a>/);
  assert.ok(html.includes("Everything below is optional. Only the run-out warning starts on."));
  assert.equal(html.includes("off until you turn it on"), false);
  for (const selector of [".whats-new-head", ".whats-new .list > li", ".whats-new .actions .btn", ".whats-new a.btn"]) {
    assert.ok(css.includes(selector), `Missing ${selector}`);
  }
  const linkRule = css.match(/\.whats-new a\.btn\s*\{[^}]*\}/);
  assert.ok(linkRule, "Missing .whats-new a.btn rule");
  assert.match(linkRule[0], /display:\s*inline-flex/);
  assert.match(linkRule[0], /align-items:\s*center/);
  const nav = js.match(/function showSettings\(\) \{[\s\S]*?\n\}/)[0];
  const code = js.match(/function openNewPrerequisite\(\) \{[\s\S]*?\n\}/)[0];
  const calls = [];
  const nodes = { "account-list": { scrollIntoView() {}, focus: () => calls.push("choose account") } };
  const openFolderSheet = source => calls.push(source);
  const location = {};
  const history = { pushState(_state, _title, url) { location.hash = url; } };
  const context = { state: { statusline: { folders: [] } }, document: { getElementById: id => nodes[id] }, location, history, openFolderSheet, route() {} };
  vm.runInNewContext(nav + "\n" + code, context);
  context.openNewPrerequisite("account");
  context.state.accounts = [{ kind: "codex", found: true, added: false }];
  context.openNewPrerequisite("account");
  assert.deepEqual(calls, ["codex", "choose account"]);
  assert.equal(context.location.hash, "#settings");
});

test("release notice jumps from overview to centered settings control without hashchange resetting focus and Back returns", () => {
  const { window, get } = page();
  const buttons = [
    { dataset: { newTarget: "account-list" }, disabled: false, listeners: {}, addEventListener(t, fn) { (this.listeners[t] ??= []).push(fn); } },
    { dataset: { newTarget: "phone-interface" }, disabled: false, listeners: {}, addEventListener(t, fn) { (this.listeners[t] ??= []).push(fn); } },
  ];
  const winHandlers = new Map();
  const scrolled = [];
  const focused = [];
  const stack = ["#overview"];
  const overviewH1 = { tabIndex: 0, focus: () => focused.push("overview-h1") };
  const settingsH1 = { tabIndex: 0, focus: () => focused.push("settings-h1") };
  get("view-overview").querySelector = selector => selector === "h1" ? overviewH1 : null;
  get("view-settings").querySelector = selector => selector === "h1" ? settingsH1 : null;
  get("account-list").disabled = false;
  get("account-list").scrollIntoView = opts => scrolled.push(["account-list", opts]);
  get("account-list").focus = opts => focused.push(["account-list", opts]);
  get("phone-interface").disabled = false;
  get("phone-interface").scrollIntoView = opts => scrolled.push(["phone-interface", opts]);
  get("phone-interface").focus = opts => focused.push(["phone-interface", opts]);
  window.scrollTo = (x, y) => scrolled.push(["window", x, y]);
  window.addEventListener = (type, fn) => { (winHandlers.get(type) ?? winHandlers.set(type, []).get(type)).push(fn); };
  window.document.querySelectorAll = selector => selector === "[data-new-target]" ? buttons : [];
  window.history.pushState = (_s, _t, url) => { window.location.hash = url; stack.push(url); };

  vm.runInNewContext(APP, window);
  window.app.state = {
    whatsNew: true,
    accounts: [{ id: "cdx", label: "default", kind: "codex", found: true, added: true, isDefault: true, dir: "/tmp/a", seats: [] }],
    phoneInterfaces: [{ name: "fixture" }],
    statusline: { folders: [] },
    sources: [],
    settings: {},
  };
  window.app.render();

  assert.equal(get("view-overview").hidden, false);
  assert.equal(get("view-settings").hidden, true);
  buttons[0].listeners.click[0]();
  assert.equal(window.location.hash, "#settings");
  assert.equal(get("view-settings").hidden, false);
  assert.equal(get("view-overview").hidden, true);
  assert.deepEqual(scrolled, [["account-list", { block: "center" }]]);
  assert.deepEqual(focused, [["account-list", { preventScroll: true }]]);
  assert.equal(get("account-list").tabIndex, -1);

  stack.pop();
  window.location.hash = stack[stack.length - 1];
  for (const fn of winHandlers.get("hashchange") ?? []) fn();
  assert.equal(get("view-overview").hidden, false);
  assert.equal(get("view-settings").hidden, true);

  scrolled.length = 0;
  focused.length = 0;
  window.app.state = {
    whatsNew: true,
    accounts: [{ id: "cdx-2", label: "other", kind: "codex", found: true, added: false, isDefault: false, dir: "/tmp/b", seats: [] }],
    phoneInterfaces: [],
    statusline: { folders: [] },
    sources: [],
    settings: {},
  };
  window.app.render();
  get("new-account-prerequisite").listeners.click[0]();
  assert.equal(window.location.hash, "#settings");
  assert.deepEqual(scrolled, [["account-list", { block: "center" }]]);
  assert.deepEqual(focused, [["account-list", { preventScroll: true }]]);
});

test("banner buttons move focus cleanly instead of dropping it to document.body when hiding themselves", async () => {
  const { window, get, document, harbor } = page();
  const focusCalls = [];
  const heading = { tabIndex: 0, focus: opts => focusCalls.push(["heading", opts]) };
  get("view-overview").querySelector = selector => selector === "h1" ? heading : null;
  get("whats-new-dismiss").focus = opts => focusCalls.push(["whats-new-dismiss", opts]);
  const settings = { sources: {}, runOutWarning: "auto" };
  let whatsNew = true;
  let survey = false;
  const makeState = () => ({ whatsNew, survey, settings: { ...settings }, accounts: [], sources: [], statusline: { folders: [] } });
  harbor.setSetting = async (name, value) => {
    settings[name] = value;
    if (name === "whatsNewSeen") { whatsNew = false; survey = true; }
    if (name === "surveyDismissed") survey = false;
  };
  harbor.state = async () => makeState();

  vm.runInNewContext(APP, window);
  window.app.state = makeState();
  window.app.render();

  const wait = () => new Promise(resolve => setImmediate(resolve));

  document.activeElement = get("whats-new-warning-off");
  get("whats-new-warning-off").listeners.click[0]({ currentTarget: get("whats-new-warning-off") });
  await wait();
  assert.equal(get("whats-new-warning").hidden, true);
  assert.deepEqual(focusCalls, [["whats-new-dismiss", { preventScroll: true }]]);

  focusCalls.length = 0;
  document.activeElement = get("whats-new-dismiss");
  get("whats-new-dismiss").listeners.click[0]({ currentTarget: get("whats-new-dismiss") });
  await wait();
  assert.equal(get("whats-new").hidden, true);
  assert.equal(heading.tabIndex, -1);
  assert.deepEqual(focusCalls, [["heading", { preventScroll: true }]]);

  focusCalls.length = 0;
  document.activeElement = get("survey-later");
  get("survey-later").listeners.click[0]({ currentTarget: get("survey-later") });
  await wait();
  assert.equal(get("survey").hidden, true);
  assert.deepEqual(focusCalls, [["heading", { preventScroll: true }]]);
});


test("add-on guide click opens the fixed documentation without changing settings", async () => {
  const handlers = [];
  const opened = [];
  const { window, document, harbor } = page();
  document.addEventListener = (type, handler) => { if (type === "click") handlers.push(handler); };
  harbor.openSource = async url => { opened.push(url); };
  vm.runInNewContext(APP, window);
  const guide = "https://github.com/Arittra-Bag/UsageHarbor#editor-add-ons";
  let prevented = false;
  const link = { getAttribute: () => guide };
  for (const handler of handlers) handler({ target: { closest: selector => selector === "a[data-source]" ? link : null }, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(opened, [guide]);
});


test("add-on guide includes source CLI installation and platform executable paths", () => {
  const guide = readFileSync(join(__dirname, "..", "README.md"), "utf8");
  for (const step of ["22.13", "23.4", "npm pack ./packaging/npm", "npm install --global", "npm prefix -g", "bin/usage-harbor", "usage-harbor.cmd"]) {
    assert.ok(guide.includes(step), `Missing ${step}`);
  }
});


test("the 2.3.0 release notes and README stay free of the spend warning, which ships in the app from 2.4.0", () => {
  const release = readFileSync(join(__dirname, "..", "docs", "releases", "2.3.0.md"), "utf8");
  const readme = readFileSync(join(__dirname, "..", "README.md"), "utf8");
  for (const content of [release, readme]) {
    assert.doesNotMatch(content, /session spend warning|spend.warning.list|new.spend|spend.guard/i);
  }
});

test("more-sessions, Suggestions Plan for select, and Overview Add a price link preserve focus", async () => {
  assert.match(html, /<section class="card" id="prices-card" aria-labelledby="prices-title">/);
  const { window, get, document, harbor } = page();
  const scrolled = [];
  const focused = [];
  const priceTarget = get("prices-card");
  priceTarget.scrollIntoView = opts => scrolled.push(opts);
  priceTarget.focus = opts => focused.push(["prices-card", opts]);
  const overviewH1 = { tabIndex: 0, focus() {} };
  const settingsH1 = { tabIndex: 0, focus: opts => focused.push(["settings-h1", opts]) };
  get("view-overview").querySelector = selector => selector === "h1" ? overviewH1 : null;
  get("view-settings").querySelector = selector => selector === "h1" ? settingsH1 : null;
  const hashListeners = [];
  window.addEventListener = (type, fn) => { if (type === "hashchange") hashListeners.push(fn); };

  const adviceItem = line => ({ head: line, text: "why", line });
  const suggestions = {
    summary: "Claude has room.",
    tools: [
      {
        source: "codex",
        tool: "codex",
        name: "Codex",
        seat: "cx-1",
        answer: "Use gpt-6.2-sol",
        main: adviceItem("codex-main"),
        subagents: adviceItem("codex-sub"),
        prompt: "prompt-cx",
        roles: [],
        notes: [],
        resets: ["5 hour"],
        plans: [{ seat: "cx-1", answer: "Use gpt-6.2-sol", main: adviceItem("codex-main"), subagents: adviceItem("codex-sub"), prompt: "prompt-cx", roles: [], room: [] }],
      },
      {
        source: "claude",
        tool: "claude-code",
        name: "Claude Code",
        seat: "cl-1",
        answer: "Use opus",
        main: adviceItem("claude-main"),
        subagents: adviceItem("claude-sub"),
        prompt: "prompt-cl",
        roles: [],
        notes: [],
        resets: ["5 hour"],
        plans: [
          { seat: "cl-1", answer: "Use opus", main: adviceItem("claude-main"), subagents: adviceItem("claude-sub"), prompt: "prompt-cl", roles: [], room: [] },
          { seat: "cl-2", answer: "Use sonnet", main: adviceItem("claude-main-2"), subagents: adviceItem("claude-sub-2"), prompt: "prompt-cl-2", roles: [], room: [] },
        ],
      },
    ],
  };
  harbor.suggestions = async () => suggestions;

  const sessions = Array.from({ length: 105 }, (_, i) => ({
    id: `s2-${i}`, source: "claude-code", folder: `/work/q-${i}`,
    startedAt: "2026-12-01T10:00:00.000Z", input: 100, cached: 0, output: 10, cost: 0.1,
  }));
  vm.runInNewContext(APP + "\n;globalThis.app.loadSuggestions = loadSuggestions;", window);
  window.app.state = {
    sessions,
    accounts: [
      { id: "cl-1", kind: "claude", label: "default", isDefault: true, found: true, seats: [{ seat: "cl-1" }, { seat: "cl-2" }] },
    ],
    sources: [],
    settings: {},
    limits: {},
  };
  const focusedKeys = [];
  const origCreate = document.createElement;
  document.createElement = tag => {
    const node = origCreate(tag);
    if (String(tag).toLowerCase() === "button") {
      node.focus = () => focusedKeys.push(node.dataset?.key);
    }
    return node;
  };
  window.app.render();

  // 1. Show 5 more focuses the 51st session row's button (index 50).
  assert.equal(get("sessions").children.length, 50);
  get("more-sessions").listeners.click[0]();
  assert.deepEqual(focusedKeys, ["claude-code:s2-50"]);
  document.createElement = origCreate;

  // 2. Suggestions "Plan for" select keeps focus when switching plan even if earlier controls change.
  get("view-suggestions").hidden = false;
  await window.app.loadSuggestions();
  const clSelectBefore = get("suggest-tools").querySelector("#sg-claude-seat");
  assert.ok(clSelectBefore);
  document.activeElement = clSelectBefore;
  // Drop Codex's main copy line or add roles copy buttons to shift focusable indices before Claude's select.
  suggestions.tools[0].roles = [{ work: "Review", name: "gpt-6.2-sol", line: "r1", own: true, note: "n" }];
  suggestions.tools[0].plans[0].roles = suggestions.tools[0].roles;
  let selectRefocused = false;
  document.createElement = tag => {
    const node = origCreate(tag);
    if (String(tag).toLowerCase() === "select") {
      node.focus = opts => { selectRefocused = node.id === "sg-claude-seat" && Boolean(opts?.preventScroll); };
    }
    return node;
  };
  clSelectBefore.value = "1";
  clSelectBefore.listeners.change[0]();
  assert.equal(selectRefocused, true);
  document.createElement = origCreate;

  // 3. Overview "Add a price" navigates via pushState without hashchange and focuses prices-card.
  window.location.hash = "#overview";
  let prevented = false;
  get("unpriced-link").listeners.click[0]({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(hashListeners.length, 1);
  assert.equal(window.location.hash, "#settings");
  assert.equal(priceTarget.tabIndex, -1);
  assert.deepEqual(scrolled, [{ block: "center" }]);
  assert.deepEqual(focused, [["prices-card", { preventScroll: true }]]);
});

test("typing a host while a connection test runs starts no second test, and a pass keeps the new host", async () => {
  const { get, harbor } = load();
  const tests = [];
  harbor.addServer = host => new Promise(done => tests.push({ host, done }));
  let resets = 0;
  get("server-form").reset = () => { resets++; };
  const host = get("server-host");
  const button = get("server-add");
  const type = value => { host.value = value; host.listeners.input[0]({ target: host }); };
  const submit = () => get("server-form").listeners.submit[0]({ preventDefault() {} });
  const settle = () => new Promise(done => setTimeout(done));

  type("one");
  void submit();
  assert.equal(button.disabled, true);
  type("two");
  assert.equal(button.disabled, true, "Test connection stays off while the test runs");
  tests[0].done({ id: "one", host: "one" });
  await settle();
  assert.deepEqual([tests.length, host.value, resets, button.disabled], [1, "two", 0, false]);

  // A pass for the host still in the box clears the form as before.
  void submit();
  tests[1].done({ id: "two", host: "two" });
  await settle();
  assert.equal(resets, 1);
});

// A server row with its last sync, drawn by the window's own code, and the 30 s tick it registers.
function serverRow(server) {
  const stub = page();
  const ticks = [];
  stub.window.setInterval = fn => ticks.push(fn);
  vm.runInNewContext(APP, stub.window);
  stub.window.app.state = { settings: {}, servers: [{ id: "box-1", host: "box", lastAt: null, files: 0, calls: 0, syncing: false, error: null, ...server }] };
  stub.window.app.renderSettings();
  return { ...stub, ticks, row: () => stub.get("servers").children[0] };
}

test("a server row's last sync counts up on the 30 s tick, in place, so focus stays on its buttons", () => {
  const start = Date.now();
  const { window, ticks, row } = serverRow({ lastAt: new Date(start - 5000).toISOString(), files: 2, calls: 3 });
  const before = row();
  const time = before.children[0].children[1].children[1];
  assert.equal(time.textContent, "5 seconds ago");
  assert.equal(before.children[0].children[1].children.at(-1), " · 2 files copied · 3 calls in this range");
  vm.runInContext(`Date.now = () => ${start + 125000}`, window);
  for (const tick of ticks) tick();
  assert.equal(time.textContent, "2 minutes ago");
  assert.equal(row(), before, "the row is not redrawn");
});

test("a retried connection test keeps the last error and steps on screen until its own result replaces them", async () => {
  const { get, harbor } = load();
  const tests = [];
  harbor.addServer = host => new Promise(done => tests.push({ host, done }));
  get("server-form").reset = () => {};
  const host = get("server-host");
  host.value = "box";
  const submit = () => get("server-form").listeners.submit[0]({ preventDefault() {} });
  const settle = () => new Promise(done => setTimeout(done));
  const refused = { error: "The server refused the connection.", steps: [{ text: "Check the address." }, { text: "Press Test connection again." }] };

  void submit();
  tests[0].done(refused);
  await settle();
  const steps = get("server-steps").children;
  assert.deepEqual([get("server-error").textContent, steps.length], [refused.error, 2]);
  // While the retry runs, nothing shrinks.
  void submit();
  assert.deepEqual([get("server-error").textContent, get("server-steps").children, get("server-steps").hidden], [refused.error, steps, false]);
  tests[1].done({ error: "No server with that name was found.", steps: [{ text: "Check the address." }] });
  await settle();
  assert.deepEqual([get("server-error").textContent, get("server-steps").children.length], ["No server with that name was found.", 1]);
  // A pass clears them.
  void submit();
  tests[2].done({ id: "box", host: "box" });
  await settle();
  assert.deepEqual([get("server-error").textContent, get("server-steps").children.length, get("server-steps").hidden], ["", 0, true]);
});

test("Sync now shows the Syncing chip at once, before main's change notice", () => {
  const { row } = serverRow({ lastAt: new Date().toISOString(), error: "The server did not answer in time." });
  const [title] = row().children[0].children;
  const chip = title.children[0];
  assert.deepEqual([chip.textContent, chip.className], ["Problem", "chip stop"]);
  const sync = row().children[1].children[0];
  sync.listeners.click[0]();
  assert.deepEqual([chip.textContent, chip.className, sync.disabled], ["Syncing", "chip off", true]);
});

test("a server that answers but has no logs yet reads Connected in a neutral chip, and a real error stays Problem", () => {
  const empty = serverRow({ lastAt: new Date().toISOString(), empty: true }).row().children[0].children;
  assert.deepEqual([empty[0].children[0].textContent, empty[0].children[0].className, empty[2].textContent],
    ["Connected", "chip off", "No usage logs found on this server yet."]);
  const broken = serverRow({ lastAt: new Date().toISOString(), empty: true, error: "The server did not answer in time." }).row().children[0].children;
  assert.deepEqual([broken[0].children[0].textContent, broken[0].children[0].className, broken[2].textContent],
    ["Problem", "chip stop", "The server did not answer in time."]);
});
