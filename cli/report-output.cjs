"use strict";
const query = require("../desktop/query.cjs");
const { money } = require("../desktop/money.cjs");

class UsageError extends Error {}

function openReport(dataDir) {
  const emitWarning = process.emitWarning;
  // Node emits this warning synchronously on the first import of node:sqlite.
  process.emitWarning = function (message, type, ...args) {
    if (type === "ExperimentalWarning" && message === "SQLite is an experimental feature and might change at any time") return;
    return emitWarning.call(this, message, type, ...args);
  };
  try {
    return query.open(dataDir);
  } finally {
    process.emitWarning = emitWarning;
  }
}

function reportError(error) {
  // The low byte is the primary SQLite result code (IOERR, CORRUPT, or NOTADB).
  if (error.code === "ERR_SQLITE_ERROR" && [10, 11, 26].includes(error.errcode & 255)) return "The ledger is damaged.";
  return error.message;
}

function limitUse(row) {
  if (row.kind === "estimate") return row.cost == null ? "Unknown" : money(row.cost) + " (estimate)";
  if (row.unlimited) return row.used == null ? "Unlimited" : row.used + " (unlimited)";
  if (row.used != null && row.entitlement != null) return row.used + " / " + row.entitlement;
  if (row.usedPercent != null) return row.usedPercent + "%";
  return row.used ?? "Unknown";
}

function limitDisplayRow(row, serverLabel) {
  const account = serverLabel ?? (row.account === "default" ? "Default" : row.account);
  return {
    Provider: row.provider,
    Account: row.unverified ? account + " (unverified)" : account,
    Window: row.window,
    Used: limitUse(row) + (row.usedSince ? " (activity since reading)" : ""),
    "Resets (UTC)": row.resetsAt,
  };
}

module.exports = { UsageError, openReport, limitDisplayRow, reportError };
