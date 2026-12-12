import { readFileSync } from "node:fs";
import { loadRejected, loadRules, removeRejectedLines, scanSkill } from "../checks.mjs";
import { normalise, parseSkill, SLUG_RE } from "../skillfile.mjs";

const MAX_BYTES = 256 * 1024;
const DOS_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const policy = (name) => readFileSync(new URL("../../config/personal/" + name, import.meta.url), "utf8");
const OPTIONS = {
  origin: "generated",
  rejected: loadRejected(policy("rejected-repos.txt"), "personal rejected repositories"),
  rules: loadRules(policy("rules.tsv")),
  allowedMetadataKeys: ["version", "author"],
  allowedCodeLanguages: ["text", "txt", "json", "yaml", "yml", "csv", "markdown", "md", "mermaid"],
};

// The existing single-file checks from the department validator.
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\b(pat|sat)\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
];

// Exact placeholder values published in the AWS docs.
const KNOWN_EXAMPLES = ["AKIAIOSFODNN7EXAMPLE", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"];
const COMMAND_PATTERNS = [
  /\b(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(ba|z)?sh\b/,
  /base64\s+(-d|--decode)[^\n|]*\|\s*(ba|z)?sh\b/,
  /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+(\/|~|\$HOME)(\s|$|\/\*)/,
  /\bsudo\s+/,
  /\bchmod\s+(-R\s+)?777\b/,
  /~\/\.ssh\/|\$HOME\/\.ssh\//,
  /\bsecurity\s+find-(generic|internet)-password\b/,
  /\.openclaw\/openclaw\.json/,
];

export function assertPersonalSkillInput(name, text) {
  if (typeof name !== "string" || !SLUG_RE.test(name) || DOS_DEVICE.test(name)) {
    throw new Error("Invalid portable skill name");
  }
  if (typeof text !== "string" || !text.isWellFormed() || Buffer.byteLength(text) > MAX_BYTES) {
    throw new Error("Invalid or oversized UTF-8 skill text");
  }
}

/** Preserve the package validator's original quote and whitespace handling. */
function packageFrontmatter(head) {
  const fields = {};
  for (const line of head.split("\n")) {
    const field = /^(name|description):\s*(.*)$/.exec(line);
    if (field) fields[field[1]] = field[2].replace(/^["']|["']$/g, "").trim();
  }
  return fields;
}

/** Check one generated SKILL.md and return the exact ZIP payload, with CRLF converted to LF. */
export function validatePersonalSkill(name, text) {
  assertPersonalSkillInput(name, text);

  const skill = parseSkill(normalise(text));
  if (!skill.ok || skill.fields.name !== name) throw new Error("Importer did not stage the selected skill");
  const { body, removed } = removeRejectedLines(skill.body, OPTIONS.rejected);
  const staged = skill.head + body;
  if (scanSkill(skill, staged, OPTIONS).fails.length) throw new Error("Importer did not stage the selected skill");
  if (removed.length || staged !== text.replace(/\r\n/g, "\n")) {
    throw new Error("Staging changed the proposed skill content");
  }

  const fields = packageFrontmatter(skill.head);
  const scrubbed = KNOWN_EXAMPLES.reduce((value, example) => value.replaceAll(example, ""), staged);
  if (fields.name !== name || !fields.description
      || SECRET_PATTERNS.some((pattern) => pattern.test(scrubbed))
      || COMMAND_PATTERNS.some((pattern) => pattern.test(staged))) {
    throw new Error("Package validation failed");
  }
  return Buffer.from(staged, "utf8");
}
