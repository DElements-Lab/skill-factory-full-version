// Read an agent skill file. Every check runs on the NFKC form, so look-alike characters (fullwidth letters, ligatures)
// cannot hide a word from the rules; "folded" text also drops case, accents and line breaks for phrase rules.
import { createHash } from "node:crypto";

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---\n/;
// Value starts YAML would read as something other than a plain one-line string.
const UNSAFE_VALUE_START = /^[|>{[&*!?%@`]/;
// First path segments on github.com that are site pages, not repository owners.
const NOT_OWNERS = new Set([
  "about", "collections", "features", "marketplace", "orgs", "settings", "sponsors", "topics", "trending", "search",
]);
const REPO_LINKS = [
  // https://github.com/o/r, www.github.com/o/r and git@github.com:o/r; not other subdomains (api.github.com below)
  /(?<![\w.-])(?:www\.)?github\.com[/:]([\w.-]+)\/([\w.-]+)/gi,
  /raw\.githubusercontent\.com\/([\w.-]+)\/([\w.-]+)/gi,
  /api\.github\.com\/repos\/([\w.-]+)\/([\w.-]+)/gi,
  /codeload\.github\.com\/([\w.-]+)\/([\w.-]+)/gi,
  /cdn\.jsdelivr\.net\/gh\/([\w.-]+)\/([\w.-]+)/gi,
  /(?<![\w.-])([\w-]+)\.github\.io\/([\w.-]+)/gi, // GitHub Pages project site: owner.github.io/repo
];

export function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Drop a byte order mark, use "\n" line ends, apply NFKC. */
export function normalise(text) {
  return (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n?/g, "\n").normalize("NFKC");
}

// Letters that keep their look after accents are dropped but are not ASCII: d-stroke, dotless i, l-stroke, o-slash.
// Built from code points so the source stays plain ASCII.
const FOLD_EXTRA = new Map([[0x111, "d"], [0x110, "d"], [0x131, "i"], [0x142, "l"], [0x141, "l"], [0xf8, "o"], [0xd8, "o"]]
  .map(([code, ascii]) => [String.fromCodePoint(code), ascii]));
const FOLD_EXTRA_RE = new RegExp(`[${[...FOLD_EXTRA.keys()].join("")}]`, "g");

/** Lower case, no accents (d-stroke -> d), whitespace runs (line breaks included) collapsed to one space. */
export function fold(text) {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(FOLD_EXTRA_RE, (ch) => FOLD_EXTRA.get(ch))
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/**
 * Frontmatter is accepted only in a strict subset of YAML: "name: <value>", "description: <value>", "metadata:" with
 * indented "key: value" lines under it, and blank lines. Anything else (quoted or spaced keys, "? key", merge keys,
 * block scalars, escapes) could make a YAML parser read something the line-based checks never saw.
 * @returns {{ ok: boolean, fields: Record<string,string>, keys: string[], metadataKeys: string[], errors: string[],
 *   head: string, body: string }}
 */
export function parseSkill(text) {
  const m = text.match(FRONTMATTER_RE);
  if (!m) return { ok: false, fields: {}, keys: [], metadataKeys: [], errors: [], head: "", body: text };
  const fields = {};
  const keys = [];
  const metadataKeys = [];
  const errors = [];
  let inMetadata = false;
  for (const line of m[1].split("\n")) {
    if (!line.trim()) continue;
    const top = line.match(/^(name|description):[ \t]+(.*)$/);
    const nested = line.match(/^[ \t]+([A-Za-z_][\w-]*):[ \t]*(.*)$/);
    if (top) {
      inMetadata = false;
      if (keys.includes(top[1])) errors.push(`duplicate key "${top[1]}"`);
      keys.push(top[1]);
      const value = top[2].trim();
      if (!value || UNSAFE_VALUE_START.test(value) || value.includes("\\")) errors.push(`unsafe value for "${top[1]}"`);
      fields[top[1]] = value.replace(/^["']|["']$/g, "").trim();
    } else if (/^metadata:[ \t]*$/.test(line)) {
      if (keys.includes("metadata")) errors.push('duplicate key "metadata"');
      keys.push("metadata");
      inMetadata = true;
    } else if (nested && inMetadata) {
      metadataKeys.push(nested[1]);
      const value = nested[2].trim();
      if (UNSAFE_VALUE_START.test(value) || value.includes("\\")) errors.push(`unsafe value for metadata "${nested[1]}"`);
    } else {
      errors.push(`line not allowed: ${line.trim().slice(0, 40)}`);
    }
  }
  return { ok: true, fields, keys, metadataKeys, errors, head: m[0], body: text.slice(m[0].length) };
}

/** Lower-case "owner/repo" slugs of every GitHub repository link in the text, in first-seen order. */
export function githubRepos(text) {
  const seen = new Set();
  for (const [i, re] of REPO_LINKS.entries()) {
    for (const m of text.matchAll(re)) {
      const owner = m[1].toLowerCase();
      if (i === 0 && NOT_OWNERS.has(owner)) continue;
      const repo = m[2].toLowerCase().replace(/\.git$/, "").replace(/\.+$/, "");
      if (repo) seen.add(`${owner}/${repo}`);
    }
  }
  return [...seen];
}

/** Hostnames the text links to: http(s) URLs (parsed, any case), protocol-relative "//host" and bare "www." hosts. */
export function linkDomains(text) {
  const seen = new Set();
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'`)\]]+/gi)) {
    try {
      seen.add(new URL(m[0]).hostname.toLowerCase());
    } catch {
      seen.add(`unparsable:${m[0].slice(0, 40)}`); // still reported, so a malformed URL is never silently trusted
    }
  }
  for (const m of text.matchAll(/(?<![:\w/])\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)) seen.add(m[1].toLowerCase());
  for (const m of text.matchAll(/(?<![\w@/.-])(www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)) seen.add(m[1].toLowerCase());
  return [...seen];
}
