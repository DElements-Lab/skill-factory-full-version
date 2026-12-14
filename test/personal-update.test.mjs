import assert from "node:assert/strict";
import test from "node:test";
import { sha256 } from "../lib/skillfile.mjs";
import { buildPersonalSkill } from "../lib/personal/build.mjs";
import { discoverPersonalRequest } from "../lib/personal/discover.mjs";
import { planFromEnvelope } from "../lib/personal/request.mjs";

const first = [
  "## Blender GLB export",
  "Trigger: A catalog collection is ready for export.",
  "Outcome: A checked catalog.glb file exists.",
  "1. Export the checked collection as catalog.glb.",
  "Check: The file contains only the catalog meshes.",
].join("\n");
const appended = "\n2. Inspect the exported material list.\nCheck: All required materials are present.";

function intake(markdown, catalog = []) {
  return discoverPersonalRequest({ goal: "Blender GLB export", id: "review", ownerId: "one",
    host: "pilot", capabilities: [], sources: [{ id: "sop", revision: "pinned", markdown }], catalog });
}

function select(input) {
  const plan = planFromEnvelope(input);
  const [candidate] = plan.candidates;
  return { plan, candidate, selection: { planHash: plan.planHash, candidateId: candidate.id } };
}

async function baseEntry() {
  const input = intake(first);
  const { candidate, selection } = select(input);
  const { skillText, receipt } = await buildPersonalSkill(input, selection);
  return {
    id: "installed", revision: "v1", name: candidate.name, trigger: candidate.trigger, outcome: candidate.outcome,
    rules: candidate.requiredRules, capabilities: candidate.requiredCapabilities, base: { skillText, sha256: receipt.skillSha256 },
  };
}

test("explicit approval builds an append-only personal copy and reports preserved checks", async () => {
  const entry = await baseEntry();
  const original = structuredClone(entry);
  const input = intake(first + appended, [entry]);
  const { candidate, selection } = select(input);
  assert.equal(candidate.disposition, "Update");
  assert.equal(candidate.catalogTarget.baseSha256, entry.base.sha256);
  assert.ok(!JSON.stringify(candidate.catalogTarget).includes("skillText"));
  await assert.rejects(buildPersonalSkill(input, selection), /explicit approval/);
  await assert.rejects(buildPersonalSkill(input, { ...selection, baseSha256: "0".repeat(64) }), /digest-pinned/);
  const built = await buildPersonalSkill(input, { ...selection, baseSha256: entry.base.sha256 });
  assert.equal(built.receipt.status, "Preview");
  assert.notEqual(built.receipt.skillSha256, entry.base.sha256);
  assert.equal(built.receipt.updateBase.sha256, entry.base.sha256);
  assert.deepEqual(built.receipt.updateBase.preservedChecks, ["The file contains only the catalog meshes."]);
  assert.equal(built.receipt.verification.targetHost, "pending");
  assert.match(built.skillText, /2\. Inspect the exported material list\./);
  assert.deepEqual(entry, original);
});

test("stale and mutated bases cannot authorize an Update", async () => {
  const entry = await baseEntry();
  const input = intake(first + appended, [entry]);
  const before = select(input);
  entry.base.skillText += "\nChanged base.\n";
  assert.throws(() => planFromEnvelope(input), /digest/);
  entry.base.sha256 = sha256(entry.base.skillText);
  const after = select(input);
  assert.notEqual(after.plan.catalogSnapshotHash, before.plan.catalogSnapshotHash);
  await assert.rejects(buildPersonalSkill(input, { ...before.selection, baseSha256: entry.base.sha256 }), /Stale/);
  await assert.rejects(buildPersonalSkill(input, { ...after.selection, baseSha256: entry.base.sha256 }), /must preserve/);
  entry.name = "different-name";
  assert.throws(() => planFromEnvelope(input), /skill name/);
});

test("a modified prior action or check fails preservation and a no-op cannot be exported", async () => {
  const entry = await baseEntry();
  for (const content of [
    first.replace("Export the checked", "Export the full") + appended,
    first.replace("only the catalog meshes.", "all visible meshes.") + appended,
  ]) {
    const input = intake(content, [entry]);
    const { selection, candidate } = select(input);
    assert.equal(candidate.disposition, "Update");
    await assert.rejects(buildPersonalSkill(input, { ...selection, baseSha256: entry.base.sha256 }), /must preserve/);
  }
  const input = intake(first, [{ ...entry, rules: [] }]);
  const { selection } = select(input);
  await assert.rejects(buildPersonalSkill(input, { ...selection, baseSha256: entry.base.sha256 }), /at least one new step/);
});
