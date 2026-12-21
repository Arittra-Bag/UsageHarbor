"use strict";
// A local log of the app's own errors, for bug reports people post in public. It never leaves the computer, and it works
// from lists of what may be written: a word, path or name of any other shape is left out. A missing detail is better
// than a private one.
const { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } = require("node:fs");
const { homedir, constants: { errno } } = require("node:os");
const { join } = require("node:path");

const MAX_BYTES = 256 * 1024;
// Everything is cut to these lengths before any pattern runs, so no error can hold the app up.
const MAX_MESSAGE = 2000;
const MAX_FRAME = 500;
const LEFT_OUT = "(text left out)";
const NOT_AN_ERROR = "Something that is not an error was thrown.";
const SEP = "(?:[\\\\/]|%2F|%5C)+";
const SEPARATOR = new RegExp(SEP, "i");
const SPLIT = new RegExp(`(${SEP})`, "i");
const list = text => new Set(text.toLowerCase().split("|"));

// The system, tool and app folders a path may name. Any other folder can be a client, a project or a person.
const FOLDERS = list("~|.|..|file:|file:~|(server)|a:|b:|c:|d:|e:|f:|c%3a|users|home|root|private|var|folders|tmp|temp|opt|usr|bin|sbin|etc|lib|local|share|srv|mnt|media|volumes|"
  + "applications|library|application support|cloudstorage|mobile documents|containers|caches|desktop|documents|downloads|onedrive|dropbox|"
  + "appdata|roaming|locallow|programs|program files|program files (x86)|programdata|windows|system32|openssh|powershell|homebrew|node_modules|"
  + "usage harbor|usage harbor server|usage harbor.app|contents|macos|resources|app.asar|app.asar.unpacked|importers|remote|statusline|spend-warning|"
  + ".config|.local|.cache|.claude|claude|projects|.codex|codex|sessions|archived_sessions|.gemini|gemini|chats|history|.copilot|session-state|.cursor|.vscode|code|cursor|user|globalstorage|workspacestorage|"
  + ".qwen|.openclaude|.commandcode|.pi|.omp|agent|.dsh|.grok|.kimi|.kimi-code|.mux|.xum|.factory|.augment|amp|threads|opencode|goose|zed|crush|hermes|.ssh");
// The app's own files, and the few of the tools and the system its errors name.
const FILES = list("settings.json|prices.json|secrets.json|usage.sqlite|weekly-digest.json|latest.json|line.txt|error.log|error.old.log|.claude.json|plan-usage-history.json|sha256sums.txt|"
  + "ssh|ssh.exe|codex.exe|claude.exe|electron|usage harbor.exe|hdiutil|ditto|powershell.exe");
const FILE_END = /(?:-(?:wal|shm)|\.next|\.tmp|\.usage-harbor-backup)$/i;
const EXTENSION = /\.(?:jsonl?|sqlite3?|db|vscdb|log|txt|md|html|csv|toml|ya?ml|exe|dmg|zip|zst|deb|appimage|c?js|tmp|lock)(?:-(?:wal|shm)|\.next|\.tmp)?(?![\w.-])/i;
const HOSTS = list("github.com|api.github.com|raw.githubusercontent.com|objects.githubusercontent.com|release-assets.githubusercontent.com|api.openai.com|status.claude.com|www.githubstatus.com");
const INSTALLER = /^UsageHarbor-\d{1,3}\.\d{1,3}\.\d{1,3}-(?:macOS|Windows|Windows-Store|Linux)-(?:arm64|x64|x86_64|amd64)\.\w{3,8}$/;
// Words that are not plain ones and still say nothing private.
const WORDS = list("(server)|non-whitespace|github|busybox|openssh|openai|macos|sqlite|codex-account-changed|codex-error|codex-home-changed|codex-missing|codex-no-account|codex-too-old");
// A lower case or capitalised word, one in capitals, a short number or a version. Keys, addresses, hosts and names with
// digits, dots, dashes or mixed case are none of these.
const PLAIN = /^(?:(?:[A-Z]?[a-z]{1,17}|[A-Z]{1,12})(?:'[a-z]{1,2})?|\d{1,7}|v?\d{1,3}\.\d{1,3}\.\d{1,3}|[-=&>|]{0,3})$/;

// Phrases that end in a value even plain words can give away: V8, Node and TLS quote what they choked on, ssh prints what
// a server sent, and a password can be a plain word.
const CUT = [
  // A slash would read as a path.
  [/Hostname\/IP does not match/, "Hostname does not match"],
  // SQLite's whole message for a failing disk. Inside any longer text it could be part of a path.
  [/^disk I\/O error$/, "disk IO error"],
  [/(Unexpected token |Received |Cannot convert |Unknown encoding: |specified: |Failed to parse URL from |Invalid regular expression: |operator to search for | on (?:string|number|bigint|boolean|symbol) |Command failed: |Iterator value |Host: |does not match certificate's altnames|is not cert's CN|The (?:sync|test) failed: |getaddrinfo E\w{1,20} (?!(?:api\.github|raw\.githubusercontent|github)\.com$))[\s\S]*/, `$1 ${LEFT_OUT}`],
  [/((?:key|token|secret|passw(?:or)?d|pwd|credential|authorization|cookie)s?)["']?\s{0,9}[:=][\s\S]*/i, `$1 ${LEFT_OUT}`],
  [/\b(bearer|basic)\s[\s\S]*/i, `$1 ${LEFT_OUT}`],
  [/\bhttps?:\/\/([^\s/:?#@"'`]*)[\s\S]*/i, (_all, host) => (HOSTS.has(host.toLowerCase()) ? host : LEFT_OUT)],
];

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// One line, whatever the text holds, cut at a space so no half word is left. What a cut leaves open is still left out,
// because a quote or a path always runs to the end.
function short(value, max) {
  const text = String(value);
  const cut = text.length > max ? text.slice(0, Math.max(0, text.lastIndexOf(" ", max))) || LEFT_OUT : text;
  return cut.normalize("NFC").replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim();
}

// The ways a path can spell the home folder: either slash, doubled or URL encoded, any case, and the /c and /mnt/c
// drives of Windows shells. A spelling this misses is still a path, so its folders are left out anyway.
function homePattern(home) {
  const [, drive, rest] = /^([a-z]:)?(.*)$/is.exec(home.normalize("NFC"));
  const names = rest.split(/[\\/]+/).filter(Boolean);
  if (!names.length) return null;
  const start = drive ? `(?:${drive[0]}(?::|%3A)|[\\\\/](?:mnt[\\\\/])?${drive[0]})` : "";
  const path = names.map(name => `(?:${escape(name)}|${escape(encodeURIComponent(name))})`).join(SEP);
  return new RegExp(`(?<![\\\\/])${start}${SEP}${path}(?![^\\\\/\\s'"\`:;,)\\]}>%])`, "gi");
}

function file(name) {
  if (FOLDERS.has(name.toLowerCase()) || FILES.has(name.replace(FILE_END, "").toLowerCase())) return name;
  const extension = EXTENSION.exec(name)?.[0];
  return extension ? `(file)${extension}` : "(folder)";
}

function path(text) {
  const names = text.split(SPLIT);
  return names.map((name, i) => {
    if (i % 2 || !name) return name;
    if (i === names.length - 1) return file(name);
    return FOLDERS.has(name.toLowerCase()) ? name : "(folder)";
  }).join("");
}

function words(text) {
  const done = [];
  for (const word of text.split(/\s+/)) {
    const [, open, core, close] = /^([([{<]{0,3})(.*?)([)\]}>.,:;!?]{0,3})$/.exec(word.slice(0, 80));
    const known = word.length < 80 && (PLAIN.test(core) || word === LEFT_OUT || word === "~" || [WORDS, FILES, HOSTS].some(set => set.has(core.toLowerCase())) || errno[core] || INSTALLER.test(core));
    if (known || WORDS.has(word.toLowerCase())) done.push(word);
    else if (done.at(-1) !== LEFT_OUT) done.push(EXTENSION.test(core) ? `${open}${file(core)}${close}` : LEFT_OUT);
  }
  return done.join(" ");
}

// Words up to the first quote or path. From there to the end is one value, since a name can hold spaces and quotes.
function tidy(text) {
  const quote = text.search(/(?<!\w)["'`]/);
  const slash = text.search(SEPARATOR);
  if (slash >= 0 && (quote < 0 || slash < quote)) {
    const start = text.lastIndexOf(" ", slash) + 1;
    return words(text.slice(0, start)) + path(text.slice(start));
  }
  if (quote < 0) return words(text);
  const mark = text[quote];
  const end = text.lastIndexOf(mark);
  const values = text.slice(quote + 1, end > quote ? end : undefined).split(`${mark} -> ${mark}`);
  const known = values.every(value => value === "~" || SEPARATOR.test(value));
  return words(text.slice(0, quote)) + (known ? values.map(value => mark + path(value) + mark).join(" -> ") : LEFT_OUT);
}

function createScrub(home = homedir()) {
  let real = home;
  try { real = realpathSync(home); } catch { /* The plain path is still replaced. */ }
  const homes = [...new Set([home, real])].map(homePattern).filter(Boolean).map(pattern => [pattern, "~"]);
  return (value, names = []) => {
    // Longest first, so user@host goes before the host alone.
    const known = [...new Set(names.filter(Boolean).flatMap(name => [name, name.split("@").at(-1)]))].sort((a, b) => b.length - a.length).map(escape);
    const servers = known.length ? [[new RegExp(`(?<![a-z0-9])(?:${known.join("|")})(?![a-z0-9])`, "gi"), "(server)"]] : [];
    return tidy([...CUT, ...homes, ...servers].reduce((text, [pattern, to]) => text.replace(pattern, to), short(value, MAX_MESSAGE)));
  };
}

const isFrame = line => line.startsWith("    at ");
// Up to 10 frames. Only a place in the app keeps its function name, and only the app and Node keep their place.
const APP = join(__dirname, "..");
const OWN_FILE = /^(?:\.unpacked)?[\\/]((?:desktop|cli|test)[\\/][\w\\/.-]{1,100}\.c?js:\d{1,7}:\d{1,7})$/;
function frames(rows) {
  return rows.slice(0, 10).map(row => {
    const text = row.slice(7, MAX_FRAME).trimEnd();
    const start = text.endsWith(")") ? text.lastIndexOf(" (") : -1;
    const place = start < 0 ? text.replace(/^async /, "") : text.slice(start + 2, -1);
    const own = place.startsWith(APP) ? OWN_FILE.exec(place.slice(APP.length))?.[1].replaceAll("\\", "/") : null;
    const name = own && start > 0 && /^[\w$.<> [\]]{1,100}$/.test(text.slice(0, start)) ? text.slice(0, start) : null;
    if (own) return ` | at ${name ? `${name} (${own})` : own}`;
    return ` | at ${/^node:[\w/]{1,80}:\d{1,7}:\d{1,7}$/.test(place) ? place : "(file)"}`;
  }).join("");
}

// The rows of a stack after its message. A stack that does not hold the message as it is now gives none, because the
// message it opens with could not be told from the frames.
function rowsOf({ message, stack }) {
  const at = typeof stack === "string" ? stack.indexOf(message) : -1;
  if (at < 0) return [];
  // The rest of the message's own line comes first.
  const rows = stack.slice(at + message.length, at + message.length + 65536).split("\n").slice(1);
  const end = rows.findIndex(row => !isFrame(row));
  return end < 0 ? rows : rows.slice(0, end);
}

// Text that came with its stack, as the import worker and Electron's warnings hand it over.
function splitText(text) {
  const rows = text.split("\n");
  let end = rows.length;
  while (end > 0 && isFrame(rows[end - 1])) end--;
  return [rows.slice(0, end).join("\n"), rows.slice(end)];
}

const NAMES = "Error|TypeError|RangeError|SyntaxError|ReferenceError|EvalError|URIError|AggregateError|AbortError|TimeoutError|DOMException";
const HEADER = new RegExp(`^(${NAMES})(?: \\[(\\w{1,60})\\])?(?:: |$)`);
const isSystem = code => typeof code === "string" && (Object.hasOwn(errno, code) || ["ENOTFOUND", "EAI_AGAIN"].includes(code));
const isCode = code => isSystem(code) || (typeof code === "string" && /^ERR_[A-Z_0-9]{1,56}$/.test(code));

// directory and servers are read at each write, because both are known only after the app starts. onCreate runs when the
// first error makes the file. An error it causes finds the file there, so it cannot start a loop.
function createErrorLog({ directory, version, servers = () => [], home, maxBytes = MAX_BYTES, onCreate = () => {} }) {
  const scrub = createScrub(home);
  const last = new Map();
  const current = () => join(directory(), "error.log");
  const older = () => join(directory(), "error.old.log");
  // A link or a pipe under the log's name is never followed, written or shown.
  const isFile = name => Boolean(lstatSync(name, { throwIfNoEntry: false })?.isFile());

  function add(area, text, key) {
    if (last.get(area) === key) return;
    const name = current();
    const line = `${new Date().toISOString()} ${version} ${area}: ${text}\n`;
    const stat = lstatSync(name, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) return;
    if (stat && stat.size + Buffer.byteLength(line) + 1 > maxBytes) renameSync(name, older());
    const fd = openSync(name, constants.O_RDWR | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0), 0o600);
    try {
      if (process.platform !== "win32") fchmodSync(fd, 0o600);
      // A full disk can cut a line off, and the next one must not run on from it.
      const { size } = fstatSync(fd);
      const end = Buffer.alloc(1);
      if (size) readSync(fd, end, 0, 1, size - 1);
      writeFileSync(fd, size && end[0] !== 10 ? `\n${line}` : line);
    } finally { closeSync(fd); }
    last.set(area, key);
    if (!stat) onCreate();
  }

  return {
    // The newest file there is, or null.
    file: () => [current(), older()].find(isFile) ?? null,
    // An error of a known part of the app. names are server names that are not saved yet.
    write(area, error, names = []) {
      try {
        const known = [...servers().map(server => server.host), ...names];
        let text, rows;
        if (typeof error === "string") {
          const [message, found] = splitText(error);
          [text, rows] = [scrub(message, known), found];
        } else if (typeof error?.message === "string") {
          text = scrub(error.message, known);
          if (isSystem(error.code) && !text.includes(error.code)) text += ` (${error.code})`;
          const why = error.cause?.message || error.cause?.code;
          if (why) text += ` Cause: ${scrub(why, known)}`;
          rows = rowsOf(error);
        } else [text, rows] = [NOT_AN_ERROR, []];
        add(area, text + frames(rows), text);
      } catch { /* A log that cannot be written never stops the app. */ }
    },
    // An error nobody caught can hold anything, so its message is written only when the system wrote it. Electron hands
    // over an unhandled rejection as the text of its stack.
    crash(area, error) {
      try {
        let name, code, message, rows;
        if (typeof error === "string") {
          const [head, found] = splitText(error);
          const header = found.length ? HEADER.exec(head.slice(0, 200)) : null;
          if (header) {
            [name, rows, message] = [header[1], found, head.slice(header[0].length)];
            code = header[2] ?? /^(?:[a-z]{1,20} )?(E[A-Z0-9_]{1,20})\b/.exec(message.slice(0, 60))?.[1];
          }
        } else if (typeof error?.message === "string") {
          ({ name, code, message } = error);
          rows = rowsOf(error);
        }
        let text = NOT_AN_ERROR;
        if (rows) {
          text = new RegExp(`^(?:${NAMES})$`).test(name) ? name : "Error";
          if (isCode(code)) text += ` ${code}`;
          const said = isSystem(code) ? scrub(message, servers().map(server => server.host)) : "";
          if (said) text += said.startsWith(`${code}: `) ? said.slice(code.length) : `: ${said}`;
          text += frames(rows);
        }
        add(area, text, text);
      } catch { /* As above. */ }
    },
    remove() {
      last.clear();
      let failed = false;
      for (const name of [current(), older()]) try { rmSync(name, { force: true }); } catch { failed = true; }
      if (failed) throw new Error("The error log could not be deleted. Check the app data folder and its permissions.");
    },
  };
}

module.exports = { createErrorLog, createScrub };
