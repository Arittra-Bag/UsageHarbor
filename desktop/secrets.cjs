"use strict";
const { readFileSync, writeFileSync, renameSync, chmodSync } = require("node:fs");

// shortcut: the optional OpenAI admin key sits in a file only this user account can read, not in the OS keychain.
// Ad hoc signed builds change identity on every update, so the keychain asked for a password again and again.
// Upgrade to the keychain once releases are signed and notarized.
function openSecrets(file, env = process.env) {
  function read() {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return {};
      throw error;
    }
  }
  const fromEnv = () => (typeof env.OPENAI_ADMIN_KEY === "string" ? env.OPENAI_ADMIN_KEY.trim() : "");
  return {
    adminKey() {
      const key = fromEnv() || read().openaiAdmin;
      if (!key) throw new Error("Save an OpenAI Admin key in Sources and settings first.");
      return key;
    },
    status() {
      return { openai: Boolean(fromEnv() || read().openaiAdmin), fromEnvironment: Boolean(fromEnv()) };
    },
    saveAdminKey(value) {
      const key = typeof value === "string" ? value.trim() : "";
      if (key && !/^sk-admin-[A-Za-z0-9_-]{12,240}$/.test(key)) {
        throw new Error("Enter a valid OpenAI Admin key, which starts with sk-admin-, or clear the field to remove it.");
      }
      const next = { ...read() };
      if (key) next.openaiAdmin = key;
      else delete next.openaiAdmin;
      writeFileSync(file + ".next", JSON.stringify(next), { mode: 0o600 });
      renameSync(file + ".next", file);
      if (process.platform !== "win32") chmodSync(file, 0o600);
    },
  };
}

module.exports = { openSecrets };
