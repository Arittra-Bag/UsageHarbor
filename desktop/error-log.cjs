"use strict";
// A local log of the app's own errors, for bug reports. It never leaves the computer, and everything written is scrubbed
// first: a missing detail is better than a private one, so text that could be quoted from a file is left out.
const { appendFileSync, chmodSync, existsSync, realpathSync, renameSync, rmSync, statSync } = require("node:fs");
const { isIPv6 } = require("node:net");
const { homedir } = require("node:os");
const { join } = require("node:path");

const MAX_BYTES = 256 * 1024;
const MAX_MESSAGE = 4000;
const LEFT_OUT = "(text left out)";
const SEP = "(?:[\\\\/]|%2F|%5C)+";
const FRAMES = /(?:\n {4}at [^\n]+)+$/;
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Every way a path can spell the home folder: either slash, doubled or URL encoded, any case, the /c and /mnt/c drives of
// Windows shells, and the dashes Claude Code names its project folders with.
function homePattern(home) {
  const [, drive, rest] = /^([a-z]:)?(.*)$/is.exec(home.normalize("NFC"));
  const parts = rest.split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return null;
  const start = drive ? `(?:${drive[0]}(?::|%3A)|[\\\\/](?:mnt[\\\\/])?${drive[0]})` : "";
  const path = parts.map(part => `(?:${escape(part)}|${escape(encodeURIComponent(part))})`).join(SEP);
  return new RegExp(`${start}${SEP}${path}(?![^\\\\/\\s'"\`:;,)\\]}>%])|${escape(home.normalize("NFC").replace(/[^a-z0-9]/gi, "-"))}(?![a-z0-9])`, "gi");
}

// JSON.parse, V8 and Node quote the value they choked on, which can be a line of a log file.
const QUOTED_VALUES = [
  [/"[^"\n]*"@[^\s"'`<>(),;]+/g, "(address)"],
  [/(?:Unexpected token |(?:\.\.\.)?")[\s\S]*is not valid JSON/g, "Text that is not valid JSON"],
  [/(Received |Cannot convert |Unknown encoding: |specified: |Failed to parse URL from |Invalid regular expression: |operator to search for | on (?:string|number|bigint|boolean|symbol) )[\s\S]*/g, `$1${LEFT_OUT}`],
  // What ssh or the server printed can name any machine or person.
  [/(The (?:sync|test) failed: )[\s\S]*/g, `$1${LEFT_OUT}`],
  [/(?<!\w)(["'`])([\s\S]*?)(?:\1(?!\w)|$)/g, (all, _quote, text) => (/^(?:[\\/~]|[a-z]:[\\/]|file:)/i.test(text) || (!/\s/.test(text) && text.length <= 100) ? all : LEFT_OUT)],
  // Text with quotes of its own closes early, so what is left of it goes too.
  [/\(text left out\)[\s\S]*["'`](?!\w)/g, LEFT_OUT],
];
// Another user's home folder, or a spelling of this one that homePattern cannot know, such as a Windows short name.
const ANY_HOME = [
  [new RegExp(`(?:[a-z](?::|%3A)|[\\\\/]mnt[\\\\/][a-z]|[\\\\/][a-z](?=[\\\\/]))?${SEP}(?:Users|home)${SEP}(?:[^\\\\/\\n'"\`:%]+(?=[\\\\/])|[^\\\\/\\s'"\`:;,)%]+)`, "gi"), "~"],
  [/(?<!\w)(?:[a-z]-)?-(?:Users|home)-[a-z0-9]+/gi, "~"],
];
const ADDRESSES = [
  // The folder of a server's copied logs is named after the server.
  [/([\\/]remote[\\/]+)[^\\/\s'"`:]+/g, "$1(server)"],
  [/(https?:\/\/[^\s?#'"]*)[?#][^\s'")]*/gi, "$1"],
  [/:\/\/[^\s/]*@[^\s/]+/g, "://(address)"],
  [/(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?!\d)/g, "(ip)"],
  [/(?<![\w.])[\da-f:.]*:[\da-f:.]+(?:%[\w.-]+)?/gi, all => {
    const text = all.replace(/[.:]+$/, end => (end === "::" ? end : ""));
    return [text, text.replace(/:\d+$/, "")].some(isIPv6) ? "(ip)" : all;
  }],
  [/[^\s"'`<>()[\]{},;:=\\/@]+(?:@|%40)(?:\(ip\)|\[[^\]\s]*\]|[^\s"'`<>()[\]{},;:=\\/@]+)/gi, "(address)"],
];
const KEYS = [
  [/\b((?:proxy-)?authorization|(?:set-)?cookie)(["']?\s*[:=]\s*)[\s\S]*/gi, "$1$2(key)"],
  [/\b(bearer|basic)\s+[^\s"',;)]{8,}/gi, "$1 (key)"],
  [/\b([\w-]*(?:key|token|secret|password|passwd|pwd|credential|auth)s?)(["']?\s*[:=]\s*["']?)[^\s"',;&)]+/gi, "$1$2(key)"],
  [/(?<![a-z0-9])(?:(?:sk|pk|rk|gh[opusr]|github_pat|glpat|xox[a-z]|hf|npm|pypi)[-_]|AIza|AKIA|ASIA|ya29\.|eyJ)[^\s"',;)]{4,}/gi, "(key)"],
  // Base64 with slashes, then any long run with a digit in it. Session ids go too.
  [/(?<![\w/\\~.-])(?=[a-z+/]*\d)(?=[^A-Z\s]*[A-Z])(?=[^a-z\s]*[a-z])[\w+][\w+/]{39,}={0,2}/gi, "(key)"],
  [/[\w+=~-]{20,}/g, run => (/\d/.test(run) || run.length >= 40 ? "(key)" : run)],
];

function createScrub(home = homedir()) {
  let real = home;
  try { real = realpathSync(home); } catch { /* The plain path is still replaced. */ }
  const homes = [...new Set([home, real])].map(homePattern).filter(Boolean).map(pattern => [pattern, "~"]);
  return (text, names = []) => {
    // Longest first, so user@host goes before the host alone.
    const known = [...new Set(names.filter(Boolean).flatMap(name => [name, name.split("@").at(-1)]))].sort((a, b) => b.length - a.length).map(escape);
    const servers = known.length ? [[new RegExp(`(?<![a-z0-9])(?:${known.join("|")})(?![a-z0-9])`, "gi"), "(server)"]] : [];
    const rules = [...QUOTED_VALUES, ...homes, ...ANY_HOME, ...ADDRESSES, ...servers, ...KEYS];
    return rules.reduce((done, [pattern, to]) => done.replace(pattern, to), String(text).normalize("NFC"));
  };
}

// The message with its cause, and the stack frames. A stack that does not hold the message as it is now is dropped, because the
// message it opens with could not be told from the frames.
function parts(error) {
  if (typeof error === "string") return [[error.replace(FRAMES, "")], FRAMES.exec(error)?.[0] ?? ""];
  if (typeof error?.message !== "string") return [["Something that is not an error was thrown."], ""];
  const { message, stack, cause } = error;
  const at = typeof stack === "string" ? stack.indexOf(message) : -1;
  const why = cause?.message || cause?.code;
  return [[message, ...(why ? [`Cause: ${why}`] : [])], at < 0 ? "" : FRAMES.exec(stack.slice(at + message.length))?.[0] ?? ""];
}

// directory and servers are read at each write, because both are known only after the app starts.
function createErrorLog({ directory, version, servers = () => [], home, maxBytes = MAX_BYTES }) {
  const scrub = createScrub(home);
  const last = new Map();
  const current = () => join(directory(), "error.log");
  const older = () => join(directory(), "error.old.log");
  // One line, whatever the error holds.
  const flat = text => text.trim().replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ");

  return {
    // The newest file there is, or null.
    file: () => [current(), older()].find(existsSync) ?? null,
    // names are server names that are not saved yet.
    write(area, error, names = []) {
      try {
        const known = [...servers().flatMap(server => [server.id, server.host]), ...names];
        const [messages, stack] = parts(error);
        const text = flat(messages.map(message => (message.length > MAX_MESSAGE ? "(message too long, left out)" : scrub(message, known))).join(" "));
        if (last.get(area) === text) return;
        const frames = stack.split("\n").filter(Boolean).slice(0, 10).map(frame => ` | ${flat(scrub(frame, known))}`).join("");
        const line = `${new Date().toISOString()} ${version} ${area}: ${text}${frames}\n`;
        const file = current();
        if (existsSync(file) && statSync(file).size + Buffer.byteLength(line) > maxBytes) renameSync(file, older());
        appendFileSync(file, line, { mode: 0o600 });
        if (process.platform !== "win32") chmodSync(file, 0o600);
        last.set(area, text);
      } catch { /* A log that cannot be written never stops the app. */ }
    },
    remove() {
      rmSync(current(), { force: true });
      rmSync(older(), { force: true });
      last.clear();
    },
  };
}

module.exports = { createErrorLog, createScrub };
