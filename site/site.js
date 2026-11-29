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
for (const button of document.querySelectorAll(".copy")) {
  button.addEventListener("click", async () => {
    const text = button.hasAttribute("data-copy-panel")
      ? document.querySelector('[role="tabpanel"]:not([hidden])').textContent
      : button.dataset.copy;
    try {
      await navigator.clipboard.writeText(text);
      button.dataset.copied = "true";
      setTimeout(() => delete button.dataset.copied, 1500);
    } catch {
      // Clipboard can be blocked (insecure context, permissions); the text stays selectable.
    }
  });
}
