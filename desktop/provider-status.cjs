"use strict";

const ENDPOINTS = Object.freeze({
  claude: { url: "https://status.claude.com/api/v2/components.json", component: "Claude Code" },
  copilot: { url: "https://www.githubstatus.com/api/v2/components.json", component: "Copilot" },
});
const EVERY = 15 * 60 * 1000;
const MAX_BYTES = 256 * 1024;
const MAX_RETRY = 24 * 60 * 60 * 1000;

async function readStatus(response, component, controller) {
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { controller.abort(); throw new Error("Status response too large."); }
    chunks.push(value);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!Array.isArray(data.components)) throw new Error("Invalid status response.");
  const found = data.components.find(row => row && row.name === component);
  if (!found || !["operational", "degraded_performance", "partial_outage", "major_outage", "under_maintenance"].includes(found.status)) {
    throw new Error("Status component unavailable.");
  }
  return { incident: found.status !== "operational" };
}

function retryAt(header, receivedAt) {
  if (header && /^\d+$/.test(header)) {
    const delay = Math.min(Number(header) * 1000, MAX_RETRY);
    return receivedAt + Math.max(EVERY, delay);
  }
  const date = Date.parse(header || "");
  return Math.min(receivedAt + MAX_RETRY, Math.max(receivedAt + EVERY, Number.isFinite(date) ? date : 0));
}

async function check(url, component, { fetch: request = fetch, timeout = 10000, now = Date.now } = {}) {
  if (!Object.values(ENDPOINTS).some(entry => entry.url === url && entry.component === component)) throw new Error("Unknown status endpoint.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await request(url, { headers: { "User-Agent": "UsageHarbor" }, redirect: "error", signal: controller.signal });
    if (response.status === 429 || !response.ok) {
      controller.abort();
      if (response.body) void response.body.cancel().catch(() => {});
    }
    if (response.status === 429) {
      return { retryAt: retryAt(response.headers.get("retry-after"), now()) };
    }
    if (!response.ok || !response.body) throw new Error("Status request failed.");
    return await readStatus(response, component, controller);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { ENDPOINTS, EVERY, MAX_BYTES, check };
