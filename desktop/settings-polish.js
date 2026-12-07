"use strict";

function renderNewFeatureStates(state) {
  const enabled = {
    "account-list": !!state.codexCheck?.enabled || (state.accounts ?? []).some(account => account.kind === "codex" && account.codexCheck),
    "provider-status": !!state.settings?.providerStatus,
    "phone-interface": !!state.phone,
    "digest-auto": state.settings?.digestAuto === true,
  };
  for (const button of document.querySelectorAll("[data-new-target]")) {
    const id = button.dataset.newTarget;
    const on = get("new-on-" + id);
    on.hidden = !enabled[id];
    if (enabled[id] && document.activeElement === button) on.focus({ preventScroll: true });
    button.hidden = enabled[id];
    button.disabled = enabled[id] || !newFeatureAvailable(id);
  }
  get("new-account-help").hidden = enabled["account-list"] || newFeatureAvailable("account-list");
}
