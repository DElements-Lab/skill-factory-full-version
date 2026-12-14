import { sha256 } from "../skillfile.mjs";

// This pilot accepts top-level ATX sections, paragraphs, flat single-line list items and
// fenced code. Fail closed on ambiguous containers instead of joining their topics.
const SETEXT_UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
const HTML_BLOCK = /^ {0,3}<\/?[A-Za-z][\w-]*(?:[ \t/>]|$)|<!--|<\?|<!\[CDATA\[|<![A-Z]/;
const LIST_ITEM = /^( {0,3})(?:[-*+]|\d{1,9}[.)])(?:[ \t]+(.*)|$)/;
const BLOCK_ITEM = /^(?:#{1,6}(?:[ \t]|$)|>|<|`{3,}|~{3,}|[-*+](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$))/;

// The caller supplies a reviewed heading-to-rule map and the authorized document text.
// Index top-level ATX headings by their exact title. Keep byte-for-byte text between the
// first and last nonblank body lines, including indentation and original line endings.
function indexHeadings(markdown) {
  const headings = new Map();
  let section;
  let fence;
  let lineNumber = 0;
  let inFlatList = false;
  for (const match of markdown.matchAll(/([^\r\n]*)(?:\r\n|[\r\n]|$)/g)) {
    lineNumber++;
    const line = match[1];
    if (!fence && line.trim()) {
      const item = LIST_ITEM.exec(line);
      const nested = inFlatList && /^[ \t]/.test(line);
      const unsupportedItem = item && (item[1].length > 0 || BLOCK_ITEM.test(item[2] ?? ""));
      if (SETEXT_UNDERLINE.test(line) || HTML_BLOCK.test(line) || /^ {0,3}>/.test(line) || nested || unsupportedItem) {
        throw new Error(`Unsupported Markdown block at line ${lineNumber}; use top-level ATX sections or normalized passages`);
      }
      // An unindented paragraph can be a lazy list continuation. Only a recognized
      // top-level heading or code fence below definitively ends that container.
      if (item) inFlatList = true;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    const heading = !fence && /^ {0,3}#{1,6}(?=[ \t]|$)(.*)$/.exec(line);
    if (heading) {
      inFlatList = false;
      const title = heading[1].replace(/[ \t]+#+[ \t]*$/, "").trim();
      section = { start: null, end: null, firstLine: null, lastLine: null };
      // A binding by title cannot distinguish repeated headings, even at different levels.
      headings.set(title, headings.has(title) ? null : section);
      continue;
    }
    if (marker) {
      const [, run, rest] = marker;
      if (fence) {
        if (run.startsWith(fence) && !rest.trim()) fence = null;
      } else if (run[0] === "~" || !rest.includes("`")) {
        inFlatList = false;
        fence = run;
      }
    }
    if (section && line.trim()) {
      section.start ??= match.index;
      section.end = match.index + line.length;
      section.firstLine ??= lineNumber;
      section.lastLine = lineNumber;
    }
  }
  if (fence) throw new Error("Markdown contains an unclosed code fence");
  return headings;
}

function isText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function requireUniqueIds(items, label) {
  if (!Array.isArray(items)) throw new Error(`${label} must be an array`);
  const ids = new Set();
  for (const item of items) {
    if (!isText(item?.id) || item.id.trim() !== item.id) throw new Error(`${label} requires a nonempty id`);
    if (ids.has(item.id)) throw new Error(`Duplicate ${label} id: ${item.id}`);
    ids.add(item.id);
  }
}

/** Convert explicit Markdown bindings to immutable-source section inputs for the planner. */
export function normalizeMarkdownSources(sources) {
  requireUniqueIds(sources, "sources");
  return sources.map((source) => {
    if (!isText(source.revision)) throw new Error("Each source needs a revision");
    if (Object.hasOwn(source, "sections")) {
      if (Object.hasOwn(source, "markdown") || Object.hasOwn(source, "bindings")) {
        throw new Error("Provide sections or Markdown bindings, not both");
      }
      requireUniqueIds(source.sections, "sections");
      return source;
    }
    if (typeof source.markdown !== "string") throw new Error("Provide inline Markdown text with bindings");
    requireUniqueIds(source.bindings, "bindings");
    const headings = indexHeadings(source.markdown);
    const sections = source.bindings.map(({ id, heading, rules }) => {
      if (!isText(heading) || !Array.isArray(rules) || !rules.length || !rules.every(isText)) {
        throw new Error("Each binding needs a heading title and nonempty rule IDs");
      }
      if (!headings.has(heading)) throw new Error(`Missing Markdown heading: ${heading}`);
      const section = headings.get(heading);
      if (!section) throw new Error(`Ambiguous Markdown heading: ${heading}`);
      if (section.start === null) throw new Error(`Empty Markdown section: ${heading}`);
      return { id, rules, locator: `L${section.firstLine}-L${section.lastLine}`, text: source.markdown.slice(section.start, section.end) };
    });
    return { id: source.id, revision: source.revision, sourceDigest: sha256(source.markdown), sections };
  });
}
