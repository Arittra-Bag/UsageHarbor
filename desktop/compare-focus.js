"use strict";

function focusAfterCompareRemove(button, next, previous) {
  const active = document.activeElement;
  if (active && active !== document.body && active !== button) return;
  for (const model of [next, previous]) {
    if (!model) continue;
    const key = CSS.escape("compare:" + model);
    const neighbor = document.querySelector(`[data-key="${key}"]:enabled`);
    if (neighbor) return neighbor.focus();
  }
  document.getElementById("compare-model-picker").focus();
}
