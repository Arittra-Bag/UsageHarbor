"use strict";

// Setup tabs: click and arrow-key navigation per the WAI-ARIA tabs pattern.
const tabs = [...document.querySelectorAll('[role="tab"]')];
function select(tab) {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
    document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
  }
}
for (const tab of tabs) {
  tab.addEventListener("click", () => select(tab));
  tab.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    const next = tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length];
    select(next);
    next.focus();
  });
}

// Copy buttons: a fixed string, or the visible setup panel's text.
const copyStatus = document.getElementById("copy-status");
let statusTimer;
function announce(message) {
  copyStatus.textContent = message;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { copyStatus.textContent = ""; }, 5000);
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
    const text = button.hasAttribute("data-copy-panel")
      ? document.querySelector('[role="tabpanel"]:not([hidden])').textContent
      : button.dataset.copy;
    try {
      await navigator.clipboard.writeText(text);
      button.dataset.copied = "true";
      setTimeout(() => delete button.dataset.copied, 1500);
      announce("Copied to clipboard.");
    } catch (error) {
      console.warn("Clipboard write failed:", error);
      const block = button.closest(".cmd, .terminal").querySelector("pre:not([hidden])");
      selectText(block.querySelector("[data-copy-target]") ?? block);
      announce("Copy was blocked by the browser. The text is selected, so press Ctrl+C or Cmd+C to copy it.");
    }
  });
}

// The System Settings link only works on a Mac. iPadOS also reports "Mac", so require a non-touch device.
if (/Mac/.test(navigator.platform) && navigator.maxTouchPoints < 2) {
  document.getElementById("open-privacy").hidden = false;
}
