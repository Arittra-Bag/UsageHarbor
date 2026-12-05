"use strict";

// Scoped WAI-ARIA tablist navigation for hero install, showcase views, and setup panels.
for (const tablist of document.querySelectorAll('[role="tablist"]')) {
  const tabs = [...tablist.querySelectorAll('[role="tab"]')];
  const scope = tablist.closest(".hero-install, .showcase, .terminal") || document;
  function selectTab(tab) {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      const panelId = t.getAttribute("aria-controls");
      if (panelId) {
        const panel = scope.querySelector(`#${CSS.escape(panelId)}`);
        if (panel) panel.hidden = !on;
      }
    }
    if (tab.dataset.shot) {
      currentShot = tab.dataset.shot;
      updateShowcase();
    }
  }
  for (const tab of tabs) {
    tab.addEventListener("click", () => selectTab(tab));
    tab.addEventListener("keydown", (event) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      const next = tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length];
      selectTab(next);
      next.focus();
    });
  }
}

// Showcase view + theme preview toggle (defaults to system color-scheme preference).
const SHOTS = {
  overview: {
    alt: "Usage Harbor overview screen with 30-day API price cost, Active now sessions, and Live or Estimated plan limits",
    caption: "Overview: live KPI cards, active sessions, and plan limits running on sample logs.",
  },
  limits: {
    alt: "Plan limits across multiple Claude Code folders, Codex, and Copilot CLI with reset times and pace forecast",
    caption: "Plan limits: multi-account Claude Code folders, Codex, and Copilot CLI with reset times and run-out warnings.",
  },
  suggestions: {
    alt: "Suggestions view recommending models per kind of work with list prices and local copy commands",
    caption: "Suggestions: role-matched models, subagent tradeoff checks, and ready terminal commands with zero tokens spent.",
  },
};

const showcaseImg = document.getElementById("showcase-img");
const showcaseCaption = document.getElementById("showcase-caption");
const themeButtons = [...document.querySelectorAll("[data-shot-theme]")];
const siteThemeButtons = [...document.querySelectorAll("[data-site-theme]")];
const prefersDark = () => Boolean(window.matchMedia?.("(prefers-color-scheme: dark)")?.matches);
function activeSiteTheme() {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === "light" || explicit === "dark") return explicit;
  return prefersDark() ? "dark" : "light";
}
let currentShot = "overview";
let currentTheme = activeSiteTheme();

function updateSiteThemeButtons() {
  const mode = activeSiteTheme();
  for (const btn of siteThemeButtons) {
    btn.setAttribute("aria-pressed", String(btn.dataset.siteTheme === mode));
  }
}

function setSiteTheme(mode) {
  document.documentElement.dataset.theme = mode;
  try { localStorage.setItem("uh-site-theme", mode); } catch {}
  updateSiteThemeButtons();
  currentTheme = mode;
  updateShowcase();
}

function updateShowcase() {
  if (!showcaseImg) return;
  const info = SHOTS[currentShot] || SHOTS.overview;
  showcaseImg.src = `images/${currentShot}-${currentTheme}.png`;
  showcaseImg.alt = info.alt;
  if (showcaseCaption) showcaseCaption.textContent = info.caption;
  for (const btn of themeButtons) {
    btn.setAttribute("aria-pressed", String(btn.dataset.shotTheme === currentTheme));
  }
}

for (const btn of siteThemeButtons) {
  btn.addEventListener("click", () => {
    setSiteTheme(btn.dataset.siteTheme === "dark" ? "dark" : "light");
  });
}
for (const btn of themeButtons) {
  btn.addEventListener("click", () => {
    currentTheme = btn.dataset.shotTheme === "dark" ? "dark" : "light";
    updateShowcase();
  });
}
updateSiteThemeButtons();
updateShowcase();

// Copy buttons: fixed string or nearest panel's active pre block.
const copyStatus = document.getElementById("copy-status");
let statusTimer;
function announce(message) {
  copyStatus.textContent = message;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { copyStatus.textContent = ""; }, 4500);
}
function selectText(element) {
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}
for (const button of document.querySelectorAll(".copy")) {
  button.addEventListener("click", async () => {
    const container = button.closest(".cmd, .terminal");
    const visiblePre = container?.querySelector("pre:not([hidden])");
    const text = button.hasAttribute("data-copy-panel")
      ? (visiblePre?.querySelector("[data-copy-target]") ?? visiblePre)?.textContent ?? ""
      : button.dataset.copy ?? "";
    try {
      await navigator.clipboard.writeText(text);
      button.dataset.copied = "true";
      setTimeout(() => delete button.dataset.copied, 1500);
      announce("Copied to clipboard.");
    } catch (error) {
      console.warn("Clipboard write failed:", error);
      if (visiblePre) selectText(visiblePre.querySelector("[data-copy-target]") ?? visiblePre);
      announce("Copy blocked by browser. Text is selected so press Ctrl+C or Cmd+C.");
    }
  });
}

// System Settings shortcut applies only to non-touch macOS devices.
if (/Mac/.test(navigator.platform) && navigator.maxTouchPoints < 2) {
  document.getElementById("open-privacy").hidden = false;
}
