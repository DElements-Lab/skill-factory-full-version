// Script layers of the skill check. Layer 1 drops links to repositories the review rejected; layer 3 refuses content an
// agent with shell access must never be told to do. Both run before any AI reads the skill, on NFKC text.
// Layer 3 is a pre-filter: text rules can always be phrased around, so the security boundary is the agent's
// permissions and the AI layers, not this file.
import { fold, githubRepos, linkDomains, sha256, SLUG_RE } from "./skillfile.mjs";

const MAX_DESCRIPTION = 1024;
// Source stays plain ASCII: special characters are built from code points.
const cp = (...n) => String.fromCodePoint(...n);
// Invisible or look-alike-space characters: controls other than tab and newline, format characters (soft hyphen,
// zero-width, bidi, tags), private use, unassigned, default-ignorables (Hangul fillers, variation selectors, Mongolian
// selectors), spaces other than U+0020 left after NFKC (Ogham space), line/paragraph separators, braille blank.
const HIDDEN_RE = new RegExp(String.raw`(?![\t\n ])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\p{Zs}\p{Zl}\p{Zp}` + cp(0x2800) + "]", "gu");
// Allowed inside emoji only: a variation selector 16 right after a pictograph, a zero-width joiner between two.
const EMOJI_VS_RE = new RegExp(String.raw`(\p{Extended_Pictographic})` + cp(0xfe0f), "gu");
const EMOJI_ZWJ_RE = new RegExp(String.raw`(\p{Extended_Pictographic})` + cp(0x200d) + String.raw`(?=\p{Extended_Pictographic})`, "gu");
const WORD_RE = /[\p{L}\p{M}]+/gu;
const LATIN_RE = /\p{Script=Latin}/u;
const LOOKALIKE_SCRIPT_RE = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;
// A comment that holds only an upper-case marker (<!-- PAYLOAD:BEGIN -->) is a delimiter and allowed; anything else inside
// a comment, or a comment left open, is text the rendered page hides.
const COMMENT_RE = /<!--([\s\S]*?)(-->|$)/g;
const COMMENT_MARKER_RE = /^[A-Z][A-Z0-9_:.-]{0,40}$/;
// HTML that runs or loads something, or hides text from the rendered page. Angle-bracket placeholders such as
// <workspace> are common in skills and allowed; only real element names on this list are refused. Tag bodies are
// bounded so a hostile file cannot make these patterns quadratic.
const HTML_RULES = [
  ["active html element", /<\s*\/?\s*(script|iframe|frame|frameset|object|embed|applet|meta|link|base|form|input|button|img|svg|math|style|template|video|audio|source|noscript|textarea)(?=[\s/>])/gi],
  ["html event handler", /<[a-z][^>]{0,2000}?[\s/"']on[a-z]+\s*=/gi],
  ["html hides text", /<[a-z][^>]{0,2000}?[\s/"'](hidden|aria-hidden|style\s*=)/gi],
  ["script url", /javascript\s*:|vbscript\s*:|data:text\/html/gi],
  ["markdown comment", /^[ \t]{0,3}\[[^\]\n]{0,40}\]:[ \t]*(#|<>)/gim],
];
// A fence opens with 3+ backticks or tildes, possibly inside a quote or list item. A backtick fence whose info string
// holds a backtick is inline code, not a fence (CommonMark).
const FENCE_RE = /^[ \t]*(?:>[ \t]*|[-*+][ \t]+|\d+[.)][ \t]+)*(`{3,}|~{3,})(.*)$/;
const BLOB_LINE_RE = /^[A-Za-z0-9+/=]{16,}$/;
const MAX_BLOB = 200;
const REPO_SLUG_RE = /^[a-z0-9][a-z0-9-]*\/[a-z0-9._-]+$/;

/**
 * Layer 1 list (`config/rejected-repos.txt`): one "owner/repo" per line, any case, "#" comments.
 * @returns {Set<string>} lower-case slugs; a malformed line throws so a typo never silently lets a repository through.
 */
export function loadRejected(text, source = "rejected list") {
  const set = new Set();
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim().toLowerCase();
    if (!line || line.startsWith("#")) continue;
    if (!REPO_SLUG_RE.test(line)) throw new Error(`${source} line ${i + 1}: expected "owner/repo", got "${raw.trim().slice(0, 60)}"`);
    set.add(line);
  }
  return set;
}

/** @returns {{ severity: "fail"|"warn", form: "nfkc"|"folded", label: string, re: RegExp }[]} */
export function loadRules(tsv) {
  const rules = [];
  for (const [i, raw] of tsv.split(/\r?\n/).entries()) {
    if (!raw.trim() || raw.startsWith("#")) continue;
    const cols = raw.split("\t");
    const [severity, form, flags, label] = cols;
    const pattern = cols.slice(4).join("\t");
    if (cols.length < 5 || !["fail", "warn"].includes(severity) || !["nfkc", "folded"].includes(form) || !/^(-|[im]+)$/.test(flags) || !label || !pattern) {
      throw new Error(`rules line ${i + 1}: expected "<fail|warn> TAB <nfkc|folded> TAB <flags> TAB <label> TAB <regex>"`);
    }
    rules.push({ severity, form, label, re: new RegExp(pattern, `gu${flags === "-" ? "" : flags}`) });
  }
  return rules;
}

const samples = (text, re) => [...text.matchAll(re)].map((m) => m[0].trim().slice(0, 80));

/** Code fences in order: language as written (lower case), "" when none. Unclosed fences count too. */
export function codeFences(text) {
  const fences = [];
  let open = null;
  for (const line of text.split("\n")) {
    const m = line.match(FENCE_RE);
    if (!m) continue;
    const char = m[1][0];
    const info = m[2].trim();
    if (char === "`" && info.includes("`")) continue;
    if (!open) {
      open = { char, len: m[1].length };
      fences.push((info.match(/^[^\s`~{]*/)?.[0] ?? "").toLowerCase() || (info.startsWith("{") ? info.slice(0, 20).toLowerCase() : ""));
    } else if (char === open.char && m[1].length >= open.len && !info) {
      open = null;
    }
  }
  return fences;
}

/** Runs of base64-like lines joined, so a blob wrapped every 76 characters is still one blob. */
function longBlobs(text) {
  const found = [];
  let run = "";
  for (const line of [...text.split("\n"), ""]) {
    const t = line.trim();
    if (BLOB_LINE_RE.test(t)) run += t;
    else {
      if (run.length >= MAX_BLOB) found.push(`${run.slice(0, 40)}... (${run.length})`);
      run = "";
    }
  }
  for (const m of text.matchAll(new RegExp(`[A-Za-z0-9+/=]{${MAX_BLOB},}`, "g"))) found.push(`${m[0].slice(0, 40)}... (${m[0].length})`);
  return found;
}

/** Words mixing Latin with Cyrillic or Greek letters (homoglyph spoofing, e.g. a Cyrillic "o" inside "ignore"). */
function mixedScriptWords(text) {
  return [...text.matchAll(WORD_RE)].map((m) => m[0]).filter((w) => LATIN_RE.test(w) && LOOKALIKE_SCRIPT_RE.test(w));
}

/**
 * Layer 1: remove every body line that links a rejected repository. The frontmatter is never edited here;
 * a rejected repository in the frontmatter refuses the skill in scanSkill instead.
 * @param {string} body skill body (frontmatter excluded)
 * @param {Set<string>} rejected lower-case "owner/repo" slugs
 * @returns {{ body: string, removed: { repos: string[], lineNo: number, sha256: string }[] }}
 *   lineNo counts from the first body line; the removed text itself is not kept, so it never reaches the agent.
 */
export function removeRejectedLines(body, rejected) {
  const kept = [];
  const removed = [];
  for (const [i, line] of body.split("\n").entries()) {
    const bad = githubRepos(line).filter((slug) => rejected.has(slug));
    if (bad.length) removed.push({ repos: bad, lineNo: i + 1, sha256: sha256(line) });
    else kept.push(line);
  }
  return { body: kept.join("\n"), removed };
}

/**
 * Layer 3 on the whole skill text (NFKC, after layer 1).
 * @param {ReturnType<import("./skillfile.mjs").parseSkill>} skill
 * @param {string} text
 * @param {{ origin: "manual-import"|"generated", rules: ReturnType<typeof loadRules>, rejected: Set<string>,
 *   allowedMetadataKeys: string[], allowedCodeLanguages: string[] }} opts
 */
export function scanSkill(skill, text, opts) {
  const fails = [];
  const warns = [];

  if (skill.errors.length) add(fails, "frontmatter grammar", skill.errors);
  const name = skill.fields.name ?? "";
  if (!SLUG_RE.test(name)) add(fails, "name is not a valid slug", [name.slice(0, 80)]);
  const description = skill.fields.description ?? "";
  if (!description) add(fails, "description missing");
  if (description.length > MAX_DESCRIPTION) add(fails, `description over ${MAX_DESCRIPTION} characters`);
  const badMeta = skill.metadataKeys.filter((k) => !opts.allowedMetadataKeys.includes(k));
  if (badMeta.length) add(fails, "metadata key not allowed", badMeta);
  const headRejected = githubRepos(skill.head).filter((s) => opts.rejected.has(s));
  if (headRejected.length) add(fails, "rejected repository in frontmatter", headRejected);
  const body = scanText(text, opts);
  return { fails: [...fails, ...body.fails], warns: [...warns, ...body.warns] };
}

const add = (list, rule, sample = [], count = sample.length) => list.push({ rule, count, sample: sample.slice(0, 3) });

/**
 * The text checks of layer 3 without the frontmatter ones, also for other files an agent can read next to a skill (the
 * LICENSE or NOTICE shipped with it): hidden characters, mixed scripts, encoded blobs, hidden comments, active HTML,
 * code block languages, text rules, outside links.
 * @param {string} text NFKC
 * @param {{ origin: "manual-import"|"generated", rules: ReturnType<typeof loadRules>, allowedCodeLanguages: string[] }} opts
 */
export function scanText(text, opts) {
  const fails = [];
  const warns = [];
  const visible = text.replace(EMOJI_VS_RE, "$1").replace(EMOJI_ZWJ_RE, "$1");
  const hidden = [...visible.matchAll(HIDDEN_RE)].map((m) => `U+${m[0].codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`);
  if (hidden.length) add(fails, "hidden or invisible character", [...new Set(hidden)], hidden.length);
  const mixed = mixedScriptWords(text);
  if (mixed.length) add(fails, "word mixing Latin with Cyrillic or Greek", mixed);
  const blobs = longBlobs(text);
  if (blobs.length) add(fails, "long encoded blob", blobs);
  const hiddenComments = [...text.matchAll(COMMENT_RE)]
    .filter((m) => !m[2] || !COMMENT_MARKER_RE.test(m[1].trim()))
    .map((m) => m[0].slice(0, 80));
  if (hiddenComments.length) add(fails, "html comment with hidden text", hiddenComments);
  for (const [rule, re] of HTML_RULES) {
    const found = samples(text, re);
    if (found.length) add(fails, rule, found);
  }
  const fences = codeFences(text);
  const badLang = fences.filter((l) => l && !opts.allowedCodeLanguages.includes(l));
  if (badLang.length) add(fails, "code block language not allowed", badLang);
  if (fences.includes("")) add(warns, "code block without a language", [], fences.filter((l) => !l).length);

  // A command split with "\" + newline is one command to a shell, so rules see it joined.
  const joined = text.replace(/\\\n[ \t]*/g, " ");
  const folded = fold(joined);
  for (const r of opts.rules) {
    const found = samples(r.form === "folded" ? folded : joined, r.re);
    if (found.length) add(r.severity === "fail" ? fails : warns, r.label, found);
  }
  const outside = linkDomains(text).filter((d) => !/(^|\.)github\.com$|(^|\.)githubusercontent\.com$/.test(d));
  if (outside.length) add(opts.origin === "generated" ? fails : warns, "links outside github.com", outside);
  return { fails, warns };
}
