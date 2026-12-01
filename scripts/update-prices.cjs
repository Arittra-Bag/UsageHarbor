'use strict';

// Downloads the LiteLLM price list and writes the trimmed catalog bundled with the app.
const fs = require('node:fs');
const { BUNDLED, refreshCatalog } = require('../desktop/pricing.cjs');

async function main() {
  const catalog = await refreshCatalog();
  // One model per line keeps price updates readable in a diff.
  const lines = Object.entries(catalog.models).map(([id, entry]) => `    ${JSON.stringify(id)}: ${JSON.stringify(entry)}`);
  const text = `{\n  "source": ${JSON.stringify(catalog.source)},\n  "fetchedAt": ${JSON.stringify(catalog.fetchedAt)},\n  "models": {\n${lines.join(',\n')}\n  }\n}\n`;
  fs.writeFileSync(BUNDLED, text);
  console.log(`Wrote ${lines.length} models (${Math.round(text.length / 1024)} KB) to ${BUNDLED}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
