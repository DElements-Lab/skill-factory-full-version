import assert from "node:assert/strict";
import test from "node:test";
import { validatePersonalSkill } from "../lib/personal/validate-skill.mjs";

const name = "catalog-copy";
const description = "Use approved input to prepare the catalog copy.";
const skill = (frontmatter, body) => ["---", ...frontmatter, "---", "", body, ""].join("\n");
const fields = ["name: " + name, "description: " + description];
const accepted = skill(fields, "Copy only the approved catalog rows.");

test("preserves validated skill bytes except LF line endings", () => {
  assert.deepEqual(validatePersonalSkill(name, accepted), Buffer.from(accepted));
  assert.deepEqual(validatePersonalSkill(name, accepted.replaceAll("\n", "\r\n")), Buffer.from(accepted));
  assert.throws(() => validatePersonalSkill(name, accepted.replaceAll("\n", "\r")), /Staging changed/);
  assert.throws(() => validatePersonalSkill(name, "\uFEFF" + accepted), /Staging changed/);
  assert.throws(() => validatePersonalSkill(name, accepted.replace("Copy", "Ｃopy")), /Staging changed/);
});

test("preserves the generated importer and independent package frontmatter decisions", () => {
  const withQuotedName = skill(['name: "' + name + '"', fields[1]], "Copy only the approved catalog rows.");
  assert.deepEqual(validatePersonalSkill(name, withQuotedName), Buffer.from(withQuotedName));
  const paddedQuotedName = withQuotedName.replace('name: "' + name + '"', 'name: "' + name + '" ');
  assert.throws(() => validatePersonalSkill(name, paddedQuotedName), /^Error: Package validation failed$/);
  assert.throws(() => validatePersonalSkill(name, skill([...fields, "metadata:", "  outside: example"], "Copy only approved rows.")),
    /^Error: Importer did not stage the selected skill$/);
  assert.throws(() => validatePersonalSkill(name, accepted + "See https://example.invalid/policy\n"),
    /^Error: Importer did not stage the selected skill$/);
  assert.throws(() => validatePersonalSkill(name, accepted + "See https://github.com/google/tink\n"), /Staging changed/);
  assert.throws(() => validatePersonalSkill(name, skill([fields[0], fields[1] + " https://github.com/google/tink"], "Copy only approved rows.")),
    /^Error: Importer did not stage the selected skill$/);
});

test("the separate single-file checks refuse token-shaped text and commands without echoing input", () => {
  const token = "xoxb-" + "a".repeat(16);
  for (const fixture of [token, "chmod -R 777 ./unused-local-folder"]) {
    assert.throws(() => validatePersonalSkill(name, accepted + fixture + "\n"), /^Error: Package validation failed$/);
  }
});
