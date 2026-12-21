"use strict";
const { readdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const js = require("@eslint/js");
const globals = require("globals");

// The window scripts in desktop/*.js are plain script tags that share one global scope. Each one is told which names the
// others declare and which of its own names they use, so an unknown, unused or doubly declared name is still reported.
// Files are read from the folder, so a new window script needs no change here.
const desktop = join(__dirname, "desktop");
const scripts = readdirSync(desktop).filter(name => name.endsWith(".js"))
  .map(name => ({ name, text: readFileSync(join(desktop, name), "utf8") }));
const declared = text => [...text.matchAll(/^(const|let|var|class|(?:async )?function\*?) ([\w$]+)/gm)]
  .map(([, kind, name]) => [name, kind === "let" || kind === "var" ? "writable" : "readonly"]);
const names = texts => Object.fromEntries(texts.flatMap(declared));
// preload.cjs adds harbor. The app has its own when(), which replaces a new browser one it does not use.
const page = { ...globals.browser, harbor: "readonly", when: "off" };

const unused = { ignoreRestSiblings: true, caughtErrorsIgnorePattern: "^_" };
const windowScripts = scripts.map(({ name, text }) => {
  const others = scripts.filter(script => script.name !== name).map(script => script.text);
  const words = new Set(others.join("\n").match(/[\w$]+/g));
  const shared = declared(text).map(([word]) => word).filter(word => words.has(word)).map(word => word.replaceAll("$", "\\$"));
  return {
    files: [`desktop/${name}`],
    // The tests load some of these files with require, which is what module is for.
    languageOptions: { sourceType: "script", globals: { ...page, module: "readonly", ...names(others) } },
    rules: { "no-unused-vars": ["error", { ...unused, varsIgnorePattern: `^(?:${shared.join("|")})$` }] }
  };
});

module.exports = [
  { ignores: ["dist/"] },
  js.configs.recommended,
  {
    rules: {
      "no-unused-vars": ["error", unused],
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-irregular-whitespace": ["error", { skipRegExps: true }],
      // Control characters are matched on purpose, to keep them out of paths and terminal output.
      "no-control-regex": "off",
      // Errors are reworded on purpose for the person reading them, without the system error behind them.
      "preserve-caught-error": "off"
    }
  },
  { files: ["**/*.cjs"], languageOptions: { sourceType: "commonjs", globals: globals.node } },
  { files: ["site/*.js"], languageOptions: { sourceType: "script", globals: globals.browser } },
  ...windowScripts,
  // provider-status.test.cjs runs one function of app.js alone and hands it this name.
  { files: ["desktop/app.js"], languageOptions: { globals: { LIMIT_TOOLS: "readonly" } } },
  // Holds the phone page's script, which is sent to the browser as text.
  { files: ["desktop/phone.cjs"], languageOptions: { globals: { document: "readonly", location: "readonly" } } },
  // Stand-ins keep the arguments of what they replace, and patterns match indented text.
  { files: ["test/**"], rules: { "no-unused-vars": ["error", { ...unused, args: "none" }], "no-regex-spaces": "off" } },
  // Runs code inside the window, so it uses the window's names.
  { files: ["test/desktop-smoke.cjs"], languageOptions: { globals: { ...page, ...names(scripts.map(script => script.text)) } } }
];
