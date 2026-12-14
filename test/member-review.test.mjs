import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { zipEntries } from "../lib/zip.mjs";

const cli = fileURLToPath(new URL("../bin/personal-skill-factory.mjs", import.meta.url));
const rule = "Only assets marked ready by the rights owner may be delivered.";
const exportNote = "Export the chosen collection to catalog.glb and reopen it to check the mesh count.";
const irrelevant = "Use the onboarding register to check the KYC record.";
const source = [rule, exportNote, irrelevant].join("\n");

function trial(t) {
  const cwd = mkdtempSync(join(tmpdir(), "Full review "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const save = (file, data) => writeFileSync(join(cwd, file), typeof data === "string" ? data : JSON.stringify(data));
  const manifest = { version: 1, request: { id: "task", ownerId: "pilot", goal: "Blender GLB export",
    host: "Codex", capabilities: ["blender.export-glb"], allowedSkillNames: ["export-blender-glb"] },
    sources: [{ id: "studio", path: "studio.md", use: "proposal" }] };
  const step = (action, check, quote) => ({ action, check, evidence: [{ sourceId: "studio", quote }] });
  const job = { name: "export-blender-glb", trigger: "A member requests a Blender delivery.",
    outcome: "A checked catalog.glb with the chosen meshes.", requiredCapabilities: ["blender.export-glb"],
    steps: [step("Check asset clearance before exporting.", "The rights owner has marked each asset ready.", rule),
      step("Export the chosen collection to catalog.glb.", "The reopened mesh count matches the collection.", exportNote)] };
  const proposal = { version: 1, jobs: [job] };
  save("studio.md", source);
  function run(mode, ...args) {
    save("input.json", manifest);
    save("proposal.json", proposal);
    const result = spawnSync(process.execPath, [cli, mode, "input.json", ...args, "proposal.json"],
      { cwd, timeout: 10000, encoding: "utf8" });
    if (result.error) throw result.error;
    return result;
  }
  const prepare = () => {
    const result = run("prepare");
    assert.equal(result.status, 0, result.stderr);
    const { plan, evidence } = JSON.parse(result.stdout);
    return { planHash: plan.planHash, candidateId: plan.candidates[0].id,
      reviewedStepIds: evidence.steps.map(s => s.sectionId) };
  };
  const build = selection => {
    save("choice.json", selection);
    return run("build", "choice.json", "output");
  };
  const fail = (result, message) => {
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.equal(existsSync(join(cwd, "output")), false);
  };
  return { cwd, save, manifest, job, proposal, prepare, build, run, fail };
}

test("a real but unrelated quote requires a new per-step decision and cannot inherit earlier approval", t => {
  const { job, prepare, fail, build, run } = trial(t);
  const first = prepare();
  job.steps[0].evidence[0].quote = irrelevant;
  const next = prepare();
  assert.notEqual(next.reviewedStepIds[0], first.reviewedStepIds[0]);
  fail(build({ ...next, reviewedStepIds: first.reviewedStepIds }), /reviewedStepIds/);
  fail(build({ ...next, reviewedStepIds: undefined }), /reviewedStepIds/);
  fail(build({ ...next, reviewedStepIds: next.reviewedStepIds.toReversed() }), /reviewedStepIds/);
  fail(run("review", "selection.json"), /terminal/i);
});

test("refuse changed use, missing source, undeclared fields and unrelated candidates in a limited manifest", t => {
  const { job, proposal, manifest, prepare, run, fail, build, save } = trial(t);
  const choice = prepare();
  manifest.sources[0].use = "sop-only";
  fail(run("prepare"), /sop-only/);
  manifest.sources[0].use = "proposal";
  save("copy.md", source);
  manifest.sources[0].path = "copy.md";
  fail(build(choice), /Stale/);
  manifest.sources[0].path = "missing.md";
  fail(run("prepare"), /ENOENT/);
  manifest.sources[0].path = "studio.md";
  proposal.jobs.push({ ...job, name: "kyc-audit", trigger: "New onboarding request.", outcome: "Checked record." });
  fail(run("prepare"), /outside.*scope/i);
  proposal.jobs.pop();
  proposal.approved = true;
  fail(run("prepare"), /Unexpected/);
  delete proposal.approved;
  manifest.version = 2;
  fail(run("prepare"), /version/);
});

test("approved steps preserve asset conditions, omit KYC and bind the receipt without copying quotes", t => {
  const { cwd, prepare, build } = trial(t);
  const choice = prepare();
  const result = build(choice);
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(readFileSync(join(cwd, "output/result/receipt.json")));
  assert.equal(receipt.skills[0].planHash, choice.planHash);
  assert.deepEqual(receipt.skills[0].reviewedStepIds, choice.reviewedStepIds);
  assert.equal(receipt.skills[0].proposalEvidence.sourceEntailment, "not-verified");
  assert.ok(!JSON.stringify(receipt).includes(rule));
  const [entry] = zipEntries(readFileSync(join(cwd, "output/result/skills/export-blender-glb.zip")),
    { match: /.*/, maxBytes: 100000 });
  assert.match(entry.data.toString(), /rights owner/);
  assert.doesNotMatch(entry.data.toString(), /KYC|onboarding/);
});

test("operator sees both texts and may reject a misleading step or choose a subset", async () => {
  const { collectReview } = await import("../lib/personal/review.mjs");
  const { preparePersonalProposal } = await import("../lib/personal/proposal.mjs");
  const job = { name: "delivery-approval", trigger: "Prepare Blender delivery.", outcome: "A cleared delivery.",
    requiredCapabilities: [], steps: [{ action: "Check that all assets are cleared.", check: "The rights owner approved delivery.",
      evidence: [{ sourceId: "studio", quote: rule }] }] };
  const other = structuredClone(job);
  other.name = "unrelated-claim";
  other.trigger = "Publish a new delivery.";
  other.steps[0].evidence[0].quote = irrelevant;
  const prepared = preparePersonalProposal({ request: { id: "request", ownerId: "owner", goal: "Blender", host: "test",
    capabilities: [] }, sources: [{ id: "studio", markdown: source }] }, { jobs: [job, other] });
  const log = [];
  const replies = [true, true, false];
  const choice = await collectReview(prepared, () => replies.shift(), line => log.push(line));
  assert.equal(replies.length, 0);
  assert.ok(log.some(line => line.includes(irrelevant)));
  assert.ok(log.some(line => line.includes(job.steps[0].action)));
  assert.deepEqual(choice.selections, [{ candidateId: prepared.plan.candidates[0].id,
    reviewedStepIds: [prepared.evidence.steps[0].sectionId] }]);
  await assert.rejects(collectReview(prepared, () => false, () => {}), /No candidate approved/);
});

test("a single invalid choice prevents partial publication in a multi-skill export", t => {
  const { manifest, proposal, job, run, build, fail } = trial(t);
  delete manifest.request.allowedSkillNames;
  const other = structuredClone(job);
  other.name = "review-handoff";
  other.trigger = "Review the handoff.";
  other.outcome = "A checked handoff.";
  proposal.jobs.push(other);
  const { plan, evidence } = JSON.parse(run("prepare").stdout);
  const selections = plan.candidates.map(c => ({ candidateId: c.id,
    reviewedStepIds: evidence.steps.filter(step => step.name === c.name).map(step => step.sectionId) }));
  fail(build({ planHash: plan.planHash, selections: [selections[0], selections[0]] }), /distinct/);
  selections[1].reviewedStepIds.pop();
  fail(build({ planHash: plan.planHash, selections }), /reviewedStepIds/);
});

test("sop-only sources require direct terminal review and never appear in agent output", t => {
  const { cwd, manifest, save } = trial(t);
  manifest.sources[0].use = "sop-only";
  delete manifest.request.allowedSkillNames;
  save("input.json", manifest);
  save("studio.md", [
    "## Blender GLB export", "Trigger: Member requests export of confidentialMarker.",
    "Outcome: A cleared delivery.", "1. Inspect confidentialMarker before export.", "Check: Asset approval exists.",
  ].join("\n"));
  for (const [mode, ...args] of [["prepare"], ["review", "choice.json"], ["build", "choice.json", "output"]]) {
    const r = spawnSync(process.execPath, [cli, mode, "input.json", ...args], { cwd, encoding: "utf8", timeout: 10000 });
    assert.doesNotMatch(r.stdout + r.stderr, /confidentialMarker/);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /sop-only/);
  }
  assert.ok(!existsSync(join(cwd, "choice.json")) && !existsSync(join(cwd, "output")));
});

test("choosing one of two proposed tasks writes only that skill with its own evidence", t => {
  const { manifest, proposal, job, run, build, cwd } = trial(t);
  delete manifest.request.allowedSkillNames;
  const other = structuredClone(job);
  other.name = "check-clearance";
  other.trigger = "Review asset clearance.";
  other.outcome = "A checked approval record.";
  other.steps.pop();
  proposal.jobs.push(other);
  const { plan, evidence } = JSON.parse(run("prepare").stdout);
  assert.equal(plan.counts.Create, 2);
  const candidate = plan.candidates.find(c => c.name === other.name);
  const selection = { candidateId: candidate.id,
    reviewedStepIds: evidence.steps.filter(step => step.name === candidate.name).map(step => step.sectionId) };
  const result = build({ planHash: plan.planHash, selections: [selection] });
  assert.equal(result.status, 0, result.stderr);
  const folder = join(cwd, "output/result");
  const receipt = JSON.parse(readFileSync(join(folder, "receipt.json")));
  assert.deepEqual(receipt.skills.map(s => s.name), ["check-clearance"]);
  assert.deepEqual(receipt.skills[0].reviewedStepIds, selection.reviewedStepIds);
  assert.ok(existsSync(join(folder, "skills/check-clearance.zip")));
  assert.ok(!existsSync(join(folder, "skills/export-blender-glb.zip")));
  assert.ok(!existsSync(join(folder, "bundle.zip")));
});
