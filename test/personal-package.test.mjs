import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { crc32 } from "node:zlib";
import { packagePersonalSkill } from "../lib/personal/package.mjs";
import { zipEntries } from "../lib/zip.mjs";

const name = "blender-deliver-catalog-glb";
const text = `---
name: ${name}
description: Export the approved collection for catalog delivery.
---

# Catalog delivery

Export only the delivery collection as catalog.glb.
`;
const digest = (data) => createHash("sha256").update(data).digest("hex");

test("archives exactly the staged SKILL.md with stable bytes, independent digests and a standard CRC", async () => {
  const [first, second] = await Promise.all([
    packagePersonalSkill({ name, text }),
    packagePersonalSkill({ name, text: text.replaceAll("\n", "\r\n") }),
  ]);
  assert.deepEqual(first, second);
  const bytes = Buffer.from(text);
  assert.equal(first.skillText, text);
  assert.equal(first.skillSha256, digest(bytes));
  assert.equal(first.archiveSha256, digest(first.archive));
  const entries = zipEntries(first.archive, { match: /.*/, maxBytes: bytes.length });
  assert.deepEqual(entries, [{ name: `${name}/SKILL.md`, data: bytes }]);
  const end = first.archive.length - 22;
  const directory = first.archive.readUInt32LE(end + 16);
  assert.equal(first.archive.readUInt32LE(14), crc32(bytes));
  assert.equal(first.archive.readUInt32LE(directory + 16), crc32(bytes));
  assert.equal(first.archive.readUInt16LE(12), 0x21); // January 1, 1980
});

test("requires a portable selected name and exactly its staged slug", async () => {
  for (const invalid of ["../other", "aux", "lpt1", "con"]) {
    await assert.rejects(packagePersonalSkill({ name: invalid, text }), /portable skill name/);
  }
  await assert.rejects(packagePersonalSkill({ name: "other-skill", text }), /did not stage/);
  await assert.rejects(packagePersonalSkill({ name, text: "Missing frontmatter" }), /did not stage/);
});

test("refuses generated-origin failures, material normalization, deleted lines, and validator failures", async () => {
  // The importer warns for manual external links and refuses them for generated skills.
  await assert.rejects(packagePersonalSkill({ name, text: text + "See https://example.com/private-sentinel\n" }),
    /^Error: Importer did not stage the selected skill$/);
  await assert.rejects(packagePersonalSkill({ name, text: text.replace("catalog.glb", "ｃatalog.glb") }),
    /Staging changed/);
  await assert.rejects(packagePersonalSkill({ name, text: text + "Check https://github.com/google/tink for clearance.\n" }),
    /Staging changed/);
  const synthetic = "xoxb-" + "a".repeat(15);
  await assert.rejects(packagePersonalSkill({ name, text: text + synthetic + "\n" }), /^Error: Package validation failed$/);
});

test("removes private staging directories after success and refusal", async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "package-cleanup-test-"));
  const keys = ["TMPDIR", "TMP", "TEMP"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  t.after(async () => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await rm(scratch, { recursive: true, force: true });
  });
  for (const key of keys) process.env[key] = scratch;
  assert.equal(tmpdir(), scratch);
  await packagePersonalSkill({ name, text });
  await assert.rejects(packagePersonalSkill({ name, text: "private-sentinel" }), /did not stage/);
  assert.deepEqual(await readdir(scratch), []);
});
