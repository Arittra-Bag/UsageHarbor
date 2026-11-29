"use strict";
const { mkdirSync, readFileSync, writeFileSync, renameSync } = require("node:fs");
const { dirname } = require("node:path");

function openVault(file, storage, platform = process.platform) {
  const slots = new Set(["project", "admin"]);
  function ready() {
    return storage.isEncryptionAvailable()
      && !(platform === "linux" && storage.getSelectedStorageBackend() === "basic_text");
  }
  function read() {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return {};
    }
  }
  function validateSlot(slot) {
    if (!slots.has(slot)) throw new Error("Unknown credential slot.");
  }
  return {
    ready,
    status() {
      const saved = read();
      return Object.fromEntries([...slots].map(slot => [slot, typeof saved[slot] === "string"]));
    },
    save(slot, value) {
      validateSlot(slot);
      if (!ready()) throw new Error("Unlock your operating system credential store first.");
      const key = typeof value === "string" ? value.trim() : "";
      if (!/^sk-[A-Za-z0-9_-]{12,240}$/.test(key) || (slot === "admin") !== key.startsWith("sk-admin-")) {
        throw new Error(slot === "admin" ? "Enter a valid organization Admin API key." : "Enter a valid project API key.");
      }
      const encrypted = storage.encryptString(key).toString("base64");
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file + ".next", JSON.stringify({ ...read(), [slot]: encrypted }), { mode: 0o600 });
      renameSync(file + ".next", file);
    },
    get(slot) {
      validateSlot(slot);
      if (!ready()) throw new Error("Unlock your operating system credential store first.");
      const value = read()[slot];
      if (!value) throw new Error("Save the " + slot + " key in Settings first.");
      return storage.decryptString(Buffer.from(value, "base64"));
    },
  };
}

module.exports = { openVault };
