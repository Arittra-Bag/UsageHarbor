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

// Showcase views synced to site appearance.
const SHOTS = {
  overview: {
    alt: "Usage Harbor overview screen with 30-day API price cost, plan value, a 7-day forecast, and Live plan limits for three Claude Code accounts",
    caption: "Overview: 30-day cost, plan value, a 7-day forecast, and plan limits per account, running on sample logs.",
  },
  limits: {
    alt: "Plan limits across three Claude Code accounts and Codex with reset times, even pace, and a run-out time",
    caption: "Plan limits: multi-account Claude Code folders, Codex, and Copilot CLI with reset times and run-out warnings.",
  },
  planner: {
    alt: "Resource Planner with a low, middle, and high cost for a run, and a check that it fits an app's daily limit",
    caption: "Resource Planner: what a run will cost before you start it, and whether it fits what is left of a daily limit.",
  },
  suggestions: {
    alt: "Suggestions view picking the account with the most room, a main model, and subagents, with the room left per account",
    caption: "Suggestions: role-matched models, subagent tradeoff checks, and ready terminal commands with zero tokens spent.",
  },
};

const showcaseImg = document.getElementById("showcase-img");
const showcaseCaption = document.getElementById("showcase-caption");
const themePill = document.getElementById("site-theme-toggle");
const colorQuery = window.matchMedia?.("(prefers-color-scheme: dark)");

function activeSiteTheme() {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === "light" || explicit === "dark") return explicit;
  return colorQuery?.matches ? "dark" : "light";
}

let currentShot = "overview";
let currentTheme = activeSiteTheme();

function updateThemeSwitch() {
  if (!themePill) return;
  const dark = activeSiteTheme() === "dark";
  themePill.setAttribute("aria-checked", String(dark));
  themePill.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
}

function updateShowcase() {
  if (!showcaseImg) return;
  const info = SHOTS[currentShot] || SHOTS.overview;
  showcaseImg.src = `images/${currentShot}-${currentTheme}.png`;
  showcaseImg.alt = info.alt;
  if (showcaseCaption) showcaseCaption.textContent = info.caption;
}

function setSiteTheme(mode) {
  document.documentElement.dataset.theme = mode;
  try { localStorage.setItem("uh-site-theme", mode); } catch {}
  currentTheme = mode;
  updateThemeSwitch();
  updateShowcase();
  window.dispatchEvent(new Event("uh-theme-change"));
}

themePill?.addEventListener("click", () => {
  setSiteTheme(activeSiteTheme() === "dark" ? "light" : "dark");
});
colorQuery?.addEventListener?.("change", () => {
  if (document.documentElement.dataset.theme) return;
  currentTheme = activeSiteTheme();
  updateThemeSwitch();
  updateShowcase();
  window.dispatchEvent(new Event("uh-theme-change"));
});
updateThemeSwitch();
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

// Cinematic perspective WaveFlow backdrop: 14 depth-sorted harmonic ribbons and drifting flow motes.
(() => {
  const canvas = document.getElementById("wave-flow");
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const reduceMotion = () => Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  const LAYER_COUNT = 14;
  const layers = Array.from({ length: LAYER_COUNT }, (_, idx) => {
    const depth = idx / (LAYER_COUNT - 1); // 0 = far calm horizon, 1 = close foreground current
    const eased = Math.pow(depth, 1.32);
    return {
      depth,
      yRatio: 0.22 + eased * 0.66,
      amp: 14 + depth * 36,
      freq: 0.0031 - depth * 0.0014,
      speed: (0.42 + depth * 0.56) * (idx % 2 === 0 ? 1 : -0.78),
      phase: idx * 0.68,
      hero: idx % 3 === 1,
      accent: idx === 10 || idx === 5,
      strokeAlpha: 0.06 + depth * 0.17,
      fillAlpha: idx % 4 === 0 ? 0.022 + depth * 0.028 : 0,
      lineWidth: 0.8 + depth * 0.95,
    };
  });

  const motes = Array.from({ length: 18 }, (_, i) => ({
    layer: (i * 3) % LAYER_COUNT,
    xSeed: (i * 0.137) % 1,
    speed: 0.012 + (i % 5) * 0.005,
    size: 1.1 + (i % 3) * 0.55,
    alpha: 0.18 + (i % 4) * 0.08,
    accent: i % 6 === 0,
  }));

  let width = 0;
  let height = 0;
  let dpr = 1;
  let raf = 0;
  let pointerX = 0.5;
  let pointerY = 0.5;
  let smoothX = 0.5;
  let smoothY = 0.5;
  const start = performance.now();

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth || 1280;
    height = window.innerHeight || 800;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function paletteForTheme() {
    return activeSiteTheme() === "dark"
      ? { primary: "134, 199, 159", secondary: "76, 158, 118", accent: "242, 122, 66", light: false }
      : { primary: "31, 74, 55", secondary: "54, 110, 84", accent: "224, 82, 29", light: true };
  }

  function waveY(layer, x, t, swayX, swayY, scrollOffset) {
    const k = x * layer.freq;
    const swell = Math.sin(k + t * layer.speed + layer.phase) * layer.amp;
    const ripple = Math.cos(k * 1.82 - t * layer.speed * 0.72 + layer.phase * 1.4) * (layer.amp * 0.36);
    const carrier = Math.sin(x * 0.00085 - t * 0.28 + layer.depth * 2.4) * (layer.amp * 0.32);
    const tilt = ((x / Math.max(1, width)) - 0.5) * swayX * (0.4 + layer.depth * 0.9);
    return height * layer.yRatio + swayY * layer.depth - scrollOffset * (0.3 + layer.depth * 0.7) + swell + ripple + carrier + tilt;
  }

  function drawFrame(now) {
    const t = (now - start) / 1000;
    smoothX += (pointerX - smoothX) * 0.045;
    smoothY += (pointerY - smoothY) * 0.045;
    const swayX = (smoothX - 0.5) * 34;
    const swayY = (smoothY - 0.5) * 18;
    const scrollOffset = ((window.scrollY || 0) * 0.06) % 120;
    const pal = paletteForTheme();

    ctx.clearRect(0, 0, width, height);
    const step = Math.max(14, Math.round(width / 64));

    for (const layer of layers) {
      const rgb = layer.accent ? pal.accent : (layer.hero ? pal.primary : pal.secondary);
      const scale = pal.light ? 0.85 : 1;
      const baseY = height * layer.yRatio;

      ctx.beginPath();
      for (let x = -step; x <= width + step; x += step) {
        const y = waveY(layer, x, t, swayX, swayY, scrollOffset);
        if (x === -step) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }

      if (layer.hero) {
        ctx.strokeStyle = `rgba(${rgb}, ${(layer.strokeAlpha * 0.42 * scale).toFixed(3)})`;
        ctx.lineWidth = layer.lineWidth + 2.8;
        ctx.stroke();
      }

      ctx.strokeStyle = `rgba(${rgb}, ${(layer.strokeAlpha * scale).toFixed(3)})`;
      ctx.lineWidth = layer.lineWidth;
      ctx.stroke();

      if (layer.fillAlpha > 0) {
        ctx.lineTo(width + step, height);
        ctx.lineTo(-step, height);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, baseY - layer.amp, 0, Math.min(height, baseY + 220));
        grad.addColorStop(0, `rgba(${rgb}, ${(layer.fillAlpha * scale).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${rgb}, 0)`);
        ctx.fillStyle = grad;
        ctx.fill();
      }
    }

    for (const mote of motes) {
      const layer = layers[mote.layer];
      const u = (mote.xSeed + t * mote.speed) % 1;
      const x = u * (width + 40) - 20;
      const y = waveY(layer, x, t, swayX, swayY, scrollOffset);
      const rgb = mote.accent ? pal.accent : pal.primary;
      const alpha = mote.alpha * (pal.light ? 0.72 : 1) * Math.sin(u * Math.PI);
      if (alpha <= 0.02) continue;
      ctx.beginPath();
      ctx.arc(x, y, mote.size, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
      ctx.fill();
    }
  }

  function tick(now) {
    drawFrame(now);
    if (!document.hidden && !reduceMotion()) raf = requestAnimationFrame(tick);
    else raf = 0;
  }

  function schedule() {
    if (raf) cancelAnimationFrame(raf);
    if (reduceMotion()) drawFrame(performance.now());
    else if (!document.hidden) raf = requestAnimationFrame(tick);
  }

  window.addEventListener("resize", () => { resize(); drawFrame(performance.now()); }, { passive: true });
  window.addEventListener("pointermove", (e) => {
    if (width > 0) pointerX = e.clientX / width;
    if (height > 0) pointerY = e.clientY / height;
  }, { passive: true });
  document.addEventListener("visibilitychange", schedule);
  window.addEventListener("uh-theme-change", () => drawFrame(performance.now()));

  resize();
  schedule();
})();
