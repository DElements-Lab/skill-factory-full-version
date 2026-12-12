import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { normalizeMarkdownSources } from "../lib/personal/markdown.mjs";

const binding = { id: "export", heading: "Blender export", rules: ["blender.glb"] };
const source = (markdown, bindings = [binding]) => ({ id: "manual", revision: "rev-1", markdown, bindings });

test("binds just the selected ATX section, preserving its original spaces and line endings", () => {
  const passage = "  Export selected meshes.  \r\n\r\nVerify the GLB.";
  const input = source("## KYC\r\nPrivate note.\r\n# Blender export ###\r\n\r\n" + passage
    + "\r\n\r\n### Other notes\r\nUnrelated rule.\r\n");
  assert.deepEqual(normalizeMarkdownSources([input]), [{
    id: "manual", revision: "rev-1", sourceDigest: createHash("sha256").update(input.markdown).digest("hex"),
    sections: [{ id: "export", rules: ["blender.glb"], locator: "L5-L7", text: passage }],
  }]);
});

test("headings inside fences are inert, including nested shorter and mismatched fence markers", () => {
  for (const [open, inside, close] of [
    ["````md", "```\n~~~", "````"], ["~~~md", "```", "~~~~"],
  ]) {
    const input = source([open, "## Blender export", inside, "## Blender export", close,
      " # Blender export", "Export the selected meshes.", "# End", "KYC rule."].join("\n"));
    assert.equal(normalizeMarkdownSources([input])[0].sections[0].text, "Export the selected meshes.");
  }
});

test("requires unique, present, nonempty literal titles and fully delimited fences", () => {
  const ambiguous = "## Blender export\nExport.\n### Blender export\nAnother rule.";
  assert.throws(() => normalizeMarkdownSources([source(ambiguous)]), /ambiguous/i);
  assert.throws(() => normalizeMarkdownSources([source("## blender export\nExport.")]), /missing/i);
  assert.throws(() => normalizeMarkdownSources([source("## Blender export\n\n### KYC\nKYC rule.")]), /empty/i);
  assert.throws(() => normalizeMarkdownSources([source("# Blender export\n~~~md\n# KYC")]), /unclosed/i);
});

test("preserves normalized snapshots and rejects invalid or duplicate bindings before planning", () => {
  const structured = { id: "snapshot", revision: "1", sections: [{ id: "a", rules: ["r"], text: "Rule" }] };
  const raw = source("# Blender export\nExport.");
  assert.equal(normalizeMarkdownSources([structured])[0], structured);
  assert.throws(() => normalizeMarkdownSources([raw, raw]), /duplicate/i);
  assert.throws(() => normalizeMarkdownSources([source(raw.markdown, [binding, binding])]), /duplicate/i);
  assert.throws(() => normalizeMarkdownSources([{ ...raw, sections: [] }]), /not both/);
  assert.throws(() => normalizeMarkdownSources([source(raw.markdown, [{ ...binding, rules: [""] }])]), /rule/i);
  assert.throws(() => normalizeMarkdownSources([{ id: "repo", revision: "1", url: "https:\/\/example.invalid" }]), /inline/i);
});

test("rejects unsupported section boundaries before an adjacent document topic can enter a binding", () => {
  for (const boundary of [
    "KYC\n---", "KYC\n======", "<!-- review notes\n# KYC\n-->", "<section>\n# KYC\n</section>",
    "- KYC checklist\n  ## Reviewers", "- item\nlazy continuation\n  ## Reviewers", "1. # KYC", "> # KYC",
  ]) {
    const markdown = `# Blender export\nOnly meshes.\n\n${boundary}\nRequest a passport.`;
    assert.throws(() => normalizeMarkdownSources([source(markdown)]), /unsupported Markdown block/i);
  }
});

test("preserves literal Markdown examples inside an authorized fenced passage", () => {
  const passage = ["Use this example.", "````md", "<!-- comment", "## KYC", "-->", "Title", "---",
    "- checklist", "> ## Quote", "```", "````"].join("\r\n");
  const markdown = "# Blender export\r\n" + passage + "\r\n# Next section\r\nOther content.";
  const [{ sections }] = normalizeMarkdownSources([source(markdown)]);
  assert.equal(sections[0].text, passage);
  assert.equal(sections[0].locator, "L2-L12");
});

test("allows flat procedure lists and binds the digest to the whole Markdown source", () => {
  const body = "1. Select meshes.\n2. Export GLB.";
  const raw = "# Blender export\n" + body + "\n## Other\nInternal note.";
  const [original, edited] = [raw, raw.replace("Internal note", "Revised note")].map((md) =>
    normalizeMarkdownSources([source(md)])[0]);
  assert.equal(original.sections[0].text, body);
  assert.deepEqual(edited.sections, original.sections);
  assert.notEqual(edited.sourceDigest, original.sourceDigest);
});
