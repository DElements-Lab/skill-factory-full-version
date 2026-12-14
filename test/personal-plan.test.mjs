import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { planPersonalSkills } from "../lib/personal/planner.mjs";

const fixturePath = fileURLToPath(new URL("./fixtures/personal-plan/blender.json", import.meta.url));
const cliPath = fileURLToPath(new URL("../bin/plan-personal-skills.mjs", import.meta.url));
const fixture = () => JSON.parse(readFileSync(fixturePath, "utf8"));
const delivery = "blender-deliver-catalog-glb";
const preview = "blender-render-product-preview";
const candidate = (plan, name) => plan.candidates.find((row) => row.name === name);
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

function runCli(path, cwd) {
  return spawnSync(process.execPath, ["--permission", "--allow-fs-read=*", cliPath, path], {
    cwd, encoding: "utf8", env: { PATH: "", HOME: cwd, USERPROFILE: cwd },
  });
}

test("plan one requested GLB skill and reuse the pinned preview; ground both in their own passages", () => {
  const input = fixture();
  const plan = planPersonalSkills(input);
  assert.equal(plan.version, 1);
  assert.equal(plan.requestId, input.request.id);
  assert.equal(plan.candidates.length, 2);
  assert.deepEqual(plan.counts, { Create: 1, Reuse: 1, Update: 0, Blocked: 0 });

  const glb = candidate(plan, delivery);
  assert.equal(glb.disposition, "Create");
  assert.ok(glb.reason);
  assert.deepEqual(glb.acceptanceCases.toSorted(), input.request.jobs[0].acceptanceCases.toSorted());
  assert.deepEqual(glb.evidence.map((e) => e.sectionId).sort(), ["catalog-export", "mesh-check"]);
  const render = candidate(plan, preview);
  assert.equal(render.disposition, "Reuse");
  assert.deepEqual(render.catalogTarget, { id: "team-render-preview", revision: "preview-pilot-v2", name: preview });
  assert.deepEqual(render.evidence.map((e) => e.sectionId), ["preview-render"]);
  for (const row of plan.candidates) {
    for (const e of row.evidence) {
      const source = input.sources.find((s) => s.id === e.sourceId);
      const section = source.sections.find((s) => s.id === e.sectionId);
      assert.equal(e.text, section.text);
      assert.equal(e.sourceRevision, source.revision);
      assert.ok(section.rules.includes(e.rule));
      assert.equal(e.sha256, sha256(section.text));
    }
  }
});

test("input order and duplicate unrelated material cannot change the shortlist or leak KYC content", () => {
  const input = fixture();
  const original = planPersonalSkills(input);
  input.request.jobs.reverse();
  input.sources[0].sections.reverse();
  for (const job of input.request.jobs) {
    job.requiredRules.reverse();
    job.acceptanceCases.reverse();
  }
  assert.deepEqual(planPersonalSkills(input), original);

  const unrelated = input.sources[0].sections.find((section) => section.id === "identity-check");
  input.sources[0].sections.push({ ...unrelated, id: "copy-of-identity-check" });
  const amended = planPersonalSkills(input);
  assert.deepEqual(amended.candidates, original.candidates);
  assert.deepEqual(amended.counts, original.counts);
  assert.ok(!JSON.stringify(amended.candidates).includes(unrelated.text));
});

test("a required asset-clearance rule is evidence for delivery and does not create a legal skill", () => {
  const input = fixture();
  const extra = { id: "asset-clearance", rules: ["asset.clearance"], text: "Confirm the catalog asset is cleared before export." };
  input.sources[0].sections.push(extra);
  input.request.jobs[0].requiredRules.push("asset.clearance");
  const plan = planPersonalSkills(input);
  assert.equal(plan.candidates.length, 2);
  assert.equal(plan.counts.Create, 1);
  assert.equal(candidate(plan, delivery).disposition, "Create");
  assert.ok(candidate(plan, delivery).evidence.some((e) => e.sectionId === extra.id && e.text === extra.text));
});

test("two jobs with one trigger and result share a candidate and retain both cases", () => {
  const input = fixture();
  const job = input.request.jobs[0];
  input.request.jobs.push({ ...job, name: "blender-check-collection", acceptanceCases: ["A missing collection stops delivery."] });
  const plan = planPersonalSkills(input);
  const merged = plan.candidates.filter((row) => row.trigger === job.trigger && row.outcome === job.outcome);
  assert.equal(merged.length, 1);
  assert.equal(plan.counts.Create, 1);
  assert.deepEqual(merged[0].acceptanceCases.toSorted(), [...job.acceptanceCases, "A missing collection stops delivery."].sort());
});

test("the same proposed name on different jobs blocks both, independently of input order", () => {
  const input = fixture();
  input.request.jobs[1].name = delivery;
  input.catalog = [];
  const first = planPersonalSkills(input);
  assert.equal(first.counts.Blocked, 2);
  assert.equal(first.counts.Create, 0);
  assert.equal(new Set(first.candidates.map((row) => row.id)).size, 2);
  input.request.jobs.reverse();
  assert.deepEqual(planPersonalSkills(input).candidates, first.candidates);
});

test("missing capabilities and missing or conflicting authorized rules each block the affected job", () => {
  const withoutHost = fixture();
  withoutHost.request.capabilities = ["blender.render"];
  assert.equal(candidate(planPersonalSkills(withoutHost), delivery).disposition, "Blocked");

  const withoutSource = fixture();
  const handbook = withoutSource.sources[0];
  const unavailable = handbook.sections.find((section) => section.id === "catalog-export");
  handbook.sections = handbook.sections.filter((section) => section.id !== unavailable.id);
  withoutSource.sources.push({ id: "outside-approval", revision: "v1", sections: [unavailable] });
  const noEvidence = planPersonalSkills(withoutSource);
  assert.equal(candidate(noEvidence, delivery).disposition, "Blocked");
  assert.equal(candidate(noEvidence, preview).disposition, "Reuse");
  assert.ok(!JSON.stringify(noEvidence.candidates).includes(unavailable.text));

  const mixedPassage = fixture();
  const exportPassage = mixedPassage.sources[0].sections.find((section) => section.id === "catalog-export");
  exportPassage.rules.push("kyc.document");
  exportPassage.text += " A KYC reviewer also screens the customer.";
  const narrowed = planPersonalSkills(mixedPassage);
  assert.equal(candidate(narrowed, delivery).disposition, "Blocked");
  assert.ok(!JSON.stringify(narrowed.candidates).includes(exportPassage.text));

  const conflict = fixture();
  conflict.sources[0].sections.push({ ...unavailable, id: "alternate-export", text: "Export all scene collections to one GLB." });
  assert.equal(candidate(planPersonalSkills(conflict), delivery).disposition, "Blocked");
});

test("catalog comparison uses the job function and flags missing rule coverage as an update", () => {
  const input = fixture();
  input.catalog[0].name = "existing-preview-routine";
  assert.equal(candidate(planPersonalSkills(input), preview).disposition, "Reuse");
  input.catalog[0].rules = ["blender.legacy-preview"];
  const changed = candidate(planPersonalSkills(input), preview);
  assert.equal(changed.disposition, "Update");
  assert.equal(changed.catalogTarget.id, input.catalog[0].id);
  assert.equal(changed.catalogTarget.revision, input.catalog[0].revision);
});

test("plan hashes bind the member, brief, source revision, catalog revision and trusted cases", () => {
  const original = planPersonalSkills(fixture());
  const edits = [
    (input) => { input.request.ownerId = "another-member"; },
    (input) => { input.request.goal += " Use the approved pilot host."; },
    (input) => { input.sources[0].revision = "handbook-pilot-v2"; },
    (input) => { input.catalog[0].revision = "preview-pilot-v3"; },
    (input) => { input.request.jobs[0].acceptanceCases.push("Verify the output exists."); },
  ];
  for (const edit of edits) {
    const input = fixture();
    edit(input);
    assert.notEqual(planPersonalSkills(input).planHash, original.planHash);
  }
  assert.deepEqual(planPersonalSkills(fixture()), original);
});

test("CLI emits the plan with child processes and filesystem writes disabled", (t) => {
  const work = mkdtempSync(join(tmpdir(), "personal-plan-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const good = runCli(fixturePath, work);
  assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(JSON.parse(good.stdout), planPersonalSkills(fixture()));
  assert.deepEqual(readdirSync(work), []);

  const invalid = join(work, "invalid.json");
  writeFileSync(invalid, JSON.stringify({ request: {}, sources: [], catalog: [] }));
  const bad = runCli(invalid, work);
  assert.notEqual(bad.status, 0);
  assert.equal(bad.stdout, "");
  assert.ok(bad.stderr.trim());
  assert.deepEqual(readdirSync(work), ["invalid.json"]);
});

test("a selected source missing from the snapshot blocks ready candidates and explains the gap", () => {
  const input = fixture();
  input.request.allowedSourceIds.push("unavailable-appendix");
  const plan = planPersonalSkills(input);
  assert.deepEqual(plan.sourceCoverage.availableSourceIds, ["mixed-handbook"]);
  assert.deepEqual(plan.sourceCoverage.unavailableSourceIds, ["unavailable-appendix"]);
  assert.deepEqual(plan.counts, { Create: 0, Reuse: 0, Update: 0, Blocked: 2 });
  for (const row of plan.candidates) assert.match(row.reason, /unavailable-appendix/);
});

test("CLI pins all submitted Markdown bytes while keeping out-of-scope text out of the shortlist", (t) => {
  const work = mkdtempSync(join(tmpdir(), "personal-plan-markdown-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const input = fixture();
  const originalSource = input.sources[0];
  const bindings = originalSource.sections.filter((section) => section.id !== "identity-check")
    .map(({ id, rules }) => ({ id, rules, heading: id }));
  const bodies = originalSource.sections.map((section) => `## ${section.id}\n${section.text}`);
  const source = {
    id: originalSource.id, revision: originalSource.revision,
    markdown: bodies.join("\n"), bindings,
  };
  input.sources = [source];
  const path = join(work, "input.json");
  const run = () => {
    writeFileSync(path, JSON.stringify(input));
    const result = runCli(path, work);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const before = run();
  source.markdown += "\n## Other KYC notes\nOUTSIDE-SCOPE-MARKER";
  const after = run();
  assert.notEqual(after.sourceSnapshotHash, before.sourceSnapshotHash);
  assert.notEqual(after.planHash, before.planHash);
  assert.deepEqual(after.candidates, before.candidates);
  assert.deepEqual(after.counts, before.counts);
  assert.ok(!JSON.stringify(after).includes("OUTSIDE-SCOPE-MARKER"));
});

test("normalized source digests must be exact lowercase SHA-256 strings", () => {
  const input = fixture();
  const valid = sha256("The original document, including unbound sections.");
  for (const value of [123, valid.toUpperCase(), valid.slice(1), " " + valid]) {
    input.sources[0].sourceDigest = value;
    assert.throws(() => planPersonalSkills(input), /sourceDigest/);
  }
  input.sources[0].sourceDigest = valid;
  assert.equal(planPersonalSkills(input).counts.Create, 1);
});

test("a matching catalog skill with an extra action or capability cannot be reused as scoped", () => {
  for (const field of ["rules", "capabilities"]) {
    const input = fixture();
    input.catalog[0][field].push("unrequested-extra");
    input.request.capabilities.push("unrequested-extra");
    const plan = planPersonalSkills(input);
    assert.equal(candidate(plan, preview).disposition, "Blocked");
    assert.equal(plan.counts.Reuse, 0);
  }
});
