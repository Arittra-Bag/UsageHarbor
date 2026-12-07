"use strict";

const OWN_PRICES = "Your own prices";

function renderCompareModelAdd(settings) {
  get("compare-model-add").disabled = (settings.compareModels?.length ?? 0) >= 10 || !get("compare-model-picker").value;
}

function renderCompareCatalog(settings, selected = get("compare-model-picker").value) {
  const picker = get("compare-model-picker");
  const pinned = settings.compareModels ?? [];
  const terms = get("compare-model-search").value.trim().toLowerCase().split(/\s+/);
  const groups = new Map();
  let keepSelection = false;
  for (const model of settings.compareModelOptions ?? []) {
    if (pinned.includes(model)) continue;
    const id = settings.compareModelProviders?.[model];
    const provider = id ? providerName(id) : OWN_PRICES;
    const searchText = `${model} ${provider} ${id ?? ""}`.toLowerCase();
    if (!terms.every(term => searchText.includes(term))) continue;
    if (!groups.has(provider)) {
      const group = el("optgroup");
      group.label = provider;
      groups.set(provider, group);
    }
    const option = el("option", null, model);
    option.value = model;
    groups.get(provider).append(option);
    if (model === selected) keepSelection = true;
  }
  const prompt = el("option", null, groups.size ? "Choose a model" : "No matching models");
  prompt.value = "";
  prompt.disabled = true;
  picker.replaceChildren(prompt, ...[...groups.values()].sort((a, b) => (b.label === OWN_PRICES) - (a.label === OWN_PRICES) || a.label.localeCompare(b.label, "en")));
  picker.value = keepSelection ? selected : "";
  renderCompareModelAdd(settings);
}
