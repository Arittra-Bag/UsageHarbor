"use strict";
const { isDeepStrictEqual } = require("node:util");

const MAX_FILE_BYTES = 1048576;
const REFUSED = "Usage Harbor could not safely edit Claude settings. Nothing was changed.";
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);

function spans(text) {
  const nextToken = /[^ \t\r\n]/g;
  const quoteOrEscape = /["\\]/g;
  const valueEnd = /[ \t\r\n,\]}]/g;
  let offset = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  function next() {
    nextToken.lastIndex = offset;
    return nextToken.exec(text)?.index ?? text.length;
  }
  function string() {
    quoteOrEscape.lastIndex = offset + 1;
    for (let match = quoteOrEscape.exec(text); match; match = quoteOrEscape.exec(text)) {
      if (match[0] === '"') {
        offset = match.index + 1;
        return;
      }
      quoteOrEscape.lastIndex++;
    }
    throw new Error(REFUSED);
  }
  function read(depth) {
    // shortcut: more than 128 levels are refused, use an iterative scanner if deeper settings need support.
    if (depth > 128) throw new Error(REFUSED);
    const start = offset = next();
    const type = text[start];
    if (type !== "{" && type !== "[") {
      if (type === '"') string();
      else {
        valueEnd.lastIndex = offset;
        offset = valueEnd.exec(text)?.index ?? text.length;
      }
      return { start, end: offset };
    }
    let leading = ++offset;
    const members = [];
    const close = type === "{" ? "}" : "]";
    while (text[offset = next()] !== close) {
      const entryStart = offset;
      let key;
      if (type === "{") {
        string();
        key = JSON.parse(text.slice(entryStart, offset));
        offset = next() + 1;
      }
      const child = read(depth + 1);
      const separator = next();
      const comma = text[separator] === "," ? separator : null;
      members.push({ start: entryStart, leading, child, key, comma });
      leading = offset = comma === null ? separator : comma + 1;
    }
    return { start, end: ++offset, type, members };
  }
  return read(0);
}

// Remember the prepared JSON values before the caller changes them, using the last occurrence of each object key.
function bind(node, value) {
  node.value = value;
  if (node.type === "[") node.members.forEach(({ child }, index) => bind(child, value[index]));
  if (node.type === "{") {
    node.active = new Map();
    node.duplicates = new Set();
    for (const member of node.members) {
      if (node.active.has(member.key)) node.duplicates.add(member.key);
      node.active.set(member.key, member);
    }
    for (const [key, { child }] of node.active) bind(child, value[key]);
  }
}

function plannedMembers(node, value) {
  const kept = new Map();
  if (node.type === "{") {
    for (const member of node.members) {
      if (Object.hasOwn(value, member.key)) kept.set(member, value[member.key]);
      else if (node.duplicates.has(member.key)) throw new Error(REFUSED);
    }
    const added = Object.keys(value).filter(key => !node.active.has(key))
      .map(key => `${JSON.stringify(key)}:${JSON.stringify(value[key])}`);
    return { kept, added };
  }
  const originals = new Set(node.members.map(({ child }) => child.value));
  let index = 0;
  for (const member of node.members) {
    if (index === value.length) break;
    const item = value[index];
    if (Object.is(member.child.value, item) || (!originals.has(item) && isDeepStrictEqual(member.child.value, item))) {
      kept.set(member, item);
      index++;
    }
  }
  // The callers remove entries in place and only append new array entries.
  if (value.slice(index).some(item => originals.has(item))) throw new Error(REFUSED);
  return { kept, added: value.slice(index).map(item => JSON.stringify(item)) };
}

function layout(text, node) {
  const end = node.members[0]?.start ?? node.end - 1;
  const gap = text.slice(node.start + 1, end);
  const eol = gap.match(/\r\n|\n|\r/)?.[0];
  if (!eol) return gap;
  const indent = gap.match(/[ \t]*$/)[0];
  return eol + (node.members.length ? indent : indent + "  ");
}

function editSpans(text, node, value, edits) {
  if (!((node.type === "{" && object(value)) || (node.type === "[" && Array.isArray(value)))) {
    if (!Object.is(node.value, value)) edits.push([node.start, node.end, JSON.stringify(value)]);
    return;
  }
  const { kept, added } = plannedMembers(node, value);
  let last;
  for (const member of kept.keys()) last = member;
  for (const member of node.members) {
    const { child, leading, key, comma } = member;
    if (!kept.has(member)) edits.push([leading, child.end, ""]);
    else if (!node.active || node.active.get(key) === member) editSpans(text, child, kept.get(member), edits);
    if (comma !== null && (!kept.has(member) || (member === last && !added.length))) edits.push([comma, comma + 1, ""]);
  }
  if (added.length) {
    const at = node.members.at(-1)?.child.end ?? node.start + 1;
    const space = layout(text, node);
    const comma = last && last.comma === null ? "," : "";
    edits.push([at, at, comma + space + added.join("," + space)]);
  }
}

function settingsText(settings, text, change) {
  if (text === null) {
    change?.(settings);
    return JSON.stringify(settings, null, 2) + "\n";
  }
  const source = change ? settings : JSON.parse(text.replace(/^\uFEFF/, ""));
  const root = spans(text);
  bind(root, source);
  change?.(settings);
  const edits = [];
  editSpans(text, root, settings, edits);
  const slices = [];
  let offset = 0;
  for (const [start, end, replacement] of edits) {
    if (start < offset || replacement === undefined) throw new Error(REFUSED);
    slices.push(text.slice(offset, start), replacement);
    offset = end;
  }
  slices.push(text.slice(offset));
  const edited = slices.join("");
  if (Buffer.byteLength(edited) > MAX_FILE_BYTES) throw new Error(REFUSED);
  try { JSON.parse(edited.replace(/^\uFEFF/, "")); } catch { throw new Error(REFUSED); }
  return edited;
}
module.exports = { MAX_FILE_BYTES, settingsText };
