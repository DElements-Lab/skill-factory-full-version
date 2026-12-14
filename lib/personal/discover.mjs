// Local extractive discovery. Members name one or more workflow headings in the goal.
// The SOP supplies the trigger, outcome, numbered actions and their observable checks.
import { fold, sha256, SLUG_RE } from "../skillfile.mjs";
import { normalizeMarkdownSources } from "./markdown.mjs";

function phrase(text) {
  return text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? "";
}

function slug(title) {
  const name = fold(title).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return SLUG_RE.test(name) ? name : `workflow-${sha256(title).slice(0, 16)}`;
}

// The shared Markdown adapter below independently validates the section boundaries
// and supplies exact body offsets. Fenced examples never nominate workflow titles.
function workflowHeadings(markdown) {
  const titles = [];
  let fence;
  for (const line of markdown.split(/\r\n?|\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      if (!fence && (marker[1][0] === "~" || !marker[2].includes("`"))) fence = marker[1];
      else if (fence && marker[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
    }
    const heading = !fence && /^ {0,3}##[ \t]+(.+?)\s*$/.exec(line);
    if (heading) {
      const title = heading[1].replace(/[ \t]+#+$/, "").trim();
      if (phrase(title)) titles.push(title);
    }
  }
  return titles;
}

// The local selector recognizes affirmative English and Vietnamese requests.
// Context and exclusions end a selection; only a conjunction or semicolon starts another.
const EN_REQUEST = /^(?:(?:i want to|i need to|please) )?(?:prepare|run|perform|build|use|create|generate) (?:the |a |an )?/u;
const VI_REQUEST = /^(?:(?:tôi muốn|tôi cần|vui lòng|hãy) )?(?:tạo|chạy|dùng|sử dụng|thực hiện|xây dựng) (?:kỹ năng (?:cho )?)?/u;
const CONTEXT = /^(?:for|without|excluding|except|cho|để|ngoại trừ|trừ|bỏ qua|không bao gồm|không kèm)(?: |$)/u;
const CONJUNCTION = /^(?:and|và) /u;
function selectedHeadings(goal, names) {
  const titles = [...new Set(names)].map((name) => ({ name, words: phrase(name) }));
  titles.sort((a, b) => b.words.length - a.words.length);
  const chosen = new Set();
  for (const sentence of goal.split(/[;\n]+/u)) {
    let rest = phrase(sentence);
    while (rest) {
      if (/^(?:không|đừng|do not|never)(?: |$)/u.test(rest)) break;
      const starts = (words) => rest === words || rest.startsWith(words + " ");
      if (!titles.some(({ words }) => starts(words))) {
        const prefix = EN_REQUEST.exec(rest) ?? VI_REQUEST.exec(rest);
        if (prefix) rest = rest.slice(prefix[0].length);
      }
      const matches = titles.filter(({ words }) => starts(words));
      if (!matches.length) break;
      const longest = matches[0];
      // Distinct headings can normalize to the same words (e.g. C++ and C).
      if (matches[1]?.words === longest.words) break;
      const tail = rest.slice(longest.words.length).trim();
      if (tail && !CONJUNCTION.test(tail) && !CONTEXT.test(tail)) break;
      chosen.add(longest.name);
      rest = CONJUNCTION.test(tail) ? tail.replace(CONJUNCTION, "") : "";
    }
  }
  return chosen;
}

function parseWorkflow(title, body) {
  const name = slug(title);
  const startLine = Number(/^L(\d+)-L\d+$/.exec(body.locator)[1]);
  const lines = [...body.text.matchAll(/([^\r\n]*)(?:\r\n|\r|\n|$)/g)];
  const fields = new Map();
  const rules = [];
  const cases = [];
  const sections = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i][1];
    if (!raw.trim()) continue;
    const field = /^(Trigger|Outcome|Requires):[ \t]+(.+)$/.exec(raw);
    if (field && !rules.length && !fields.has(field[1]) && field[2].trim()) {
      fields.set(field[1], field[2].trim());
      continue;
    }
    const action = /^(\d{1,4})\. ([^\s].*)$/.exec(raw);
    const next = lines[i + 1];
    const check = next && /^Check: ([^\s].*)$/.exec(next[1]);
    const n = rules.length + 1;
    if (!action || action[1] !== String(n) || !check) {
      throw new TypeError(`Invalid SOP in "${title}" at line ${startLine + i}. Use Trigger, Outcome, optional Requires, and consecutive numbered steps followed immediately by Check.`);
    }
    const text = body.text.slice(lines[i].index, next.index + next[1].length);
    const fingerprint = sha256(raw + "\n" + next[1]);
    const rule = `${name}.step.${String(n).padStart(4, "0")}.${fingerprint}`;
    sections.push({ id: rule, rules: [rule], locator: `L${startLine + i}-L${startLine + i + 1}`, text });
    rules.push(rule);
    cases.push(check[1].trim());
    i++;
  }
  if (!fields.has("Trigger") || !fields.has("Outcome")) {
    throw new TypeError(`Workflow "${title}" requires a Trigger and an Outcome from its source.`);
  }
  const caps = fields.has("Requires") ? fields.get("Requires").split(",").map((value) => value.trim()) : [];
  if (caps.some((value) => !value)) throw new TypeError(`Empty capability in "${title}".`);
  return { sections, job: { name, trigger: fields.get("Trigger"), outcome: fields.get("Outcome"),
    requiredCapabilities: caps, requiredRules: rules, acceptanceCases: cases } };
}

/** Turn selected level-two Markdown workflows into a trusted local planner envelope. */
export function discoverPersonalRequest({ goal, host, capabilities, sources, catalog = [], ownerId, id }) {
  if (typeof goal !== "string" || !goal.trim()) throw new TypeError("A nonempty goal is required.");
  if (!Array.isArray(sources)) throw new TypeError("sources must be an array");
  const documents = sources.map((source) => {
    if (typeof source?.markdown !== "string") throw new TypeError("Each source must have inline Markdown text.");
    return { source, titles: workflowHeadings(source.markdown) };
  });
  const selected = selectedHeadings(goal, documents.flatMap(({ titles }) => titles));
  const jobs = [];
  const procedures = new Map();
  const snapshots = documents.map(({ source, titles }) => {
    const names = [...new Set(titles.filter((title) => selected.has(title)))];
    const sections = [];
    if (names.length) {
      const bindings = names.map((heading) => ({ id: slug(heading), heading, rules: [slug(heading)] }));
      const [snapshot] = normalizeMarkdownSources([{ id: source.id, revision: source.revision, markdown: source.markdown, bindings }]);
      for (const [i, title] of names.entries()) {
        const result = parseWorkflow(title, snapshot.sections[i]);
        const jobKey = JSON.stringify([result.job.trigger, result.job.outcome].map((v) => v.toLowerCase().replace(/\s+/gu, " ")));
        const definition = JSON.stringify(result.sections.map((section) => section.text.replace(/\r\n?/g, "\n")));
        if (procedures.has(jobKey) && procedures.get(jobKey) !== definition) {
          throw new TypeError(`Conflicting SOP definitions for "${title}". Review the ordered procedures before planning.`);
        }
        procedures.set(jobKey, definition);
        jobs.push(result.job);
        sections.push(...result.sections);
      }
    }
    return { id: source.id, revision: source.revision, sourceDigest: sha256(source.markdown), sections };
  });
  return { version: 1, request: { id, ownerId, goal, host, capabilities, allowedSourceIds: sources.map((s) => s.id), jobs },
    sources: normalizeMarkdownSources(snapshots), catalog };
}
