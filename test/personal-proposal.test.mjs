import assert from "node:assert/strict";
import test from "node:test";
import { sha256 } from "../lib/skillfile.mjs";
import { zipEntries } from "../lib/zip.mjs";
import { buildPersonalSkill } from "../lib/personal/build.mjs";
import { discoverPersonalRequest } from "../lib/personal/discover.mjs";
import { buildPersonalProposal, preparePersonalProposal } from "../lib/personal/proposal.mjs";
import { planFromEnvelope } from "../lib/personal/request.mjs";

const policy = "Customers may request a return within fourteen days.\r\nOnly unopened items qualify.";
const guidance = "Record the date and condition before proposing an eligibility decision.";
const action = "Compare the return date and condition with the policy criteria.";
const check = "Only unopened items within fourteen days qualify.";
const trigger = "A member needs to assess a return request.";
const outcome = "A proposed eligibility decision is available for review.";

function fixture() {
  const manifest = {
    request: { id: "test-proposal", ownerId: "member-one", goal: "Assess returns", host: "pilot", capabilities: [] },
    sources: [
      { id: "policy", revision: "reviewed", markdown: "# Quy định\r\n\r\n" + policy + "\r\n" },
      { id: "guide", markdown: "## Returns\n" + guidance + "\n\n## Photo processing\nWatermark all photographs." },
    ],
  };
  const step = { action, check, evidence: [{ sourceId: "policy", quote: policy }, { sourceId: "guide", quote: guidance }] };
  const proposal = { jobs: [{ name: "returns-eligibility", trigger, outcome, requiredCapabilities: [], steps: [step] }] };
  return { manifest, proposal, step };
}

function select(plan, candidate = plan.candidates[0]) {
  return { planHash: plan.planHash, candidateId: candidate.id };
}

test("derives a reviewable approved proposal from mixed Markdown and packages only its derived skill", async () => {
  const { manifest, proposal } = fixture();
  const prepared = preparePersonalProposal(manifest, proposal);
  const [candidate] = prepared.plan.candidates;
  assert.equal(candidate.disposition, "Create");
  assert.equal(candidate.buildable, true);
  assert.equal(candidate.buildPreflight.status, "passed");
  assert.equal(prepared.evidence.kind, "ai-derived-sop");
  assert.equal(prepared.evidence.sourceEntailment, "not-verified");

  const [source] = manifest.sources;
  const span = prepared.evidence.steps[0].spans.find(({ sourceId }) => sourceId === source.id);
  assert.equal(span.quote, policy);
  assert.equal(span.sourceSha256, sha256(source.markdown));
  assert.equal(span.sha256, sha256(policy));
  assert.equal(span.revision, "reviewed");
  assert.deepEqual([span.firstLine, span.lastLine], [3, 4]);
  assert.equal(Buffer.from(source.markdown).subarray(span.startByte, span.endByte).toString(), policy);
  assert.equal(prepared.input.sources.find(({ id }) => id === "policy").sections.length, 0);
  assert.match(candidate.evidence[0].locator, /^Derived SOP step 1$/);
  assert.equal(candidate.evidence[0].sourceId, prepared.evidence.derivedSourceId);

  const { archive, skillText, receipt } = await buildPersonalProposal(manifest, proposal, select(prepared.plan));
  const entries = zipEntries(archive, { match: /.*/, maxBytes: 20_000 });
  assert.deepEqual(entries.map(({ name }) => name), ["returns-eligibility/SKILL.md"]);
  assert.equal(entries[0].data.toString(), skillText);
  assert.match(skillText, /Compare the return date and condition/);
  assert.doesNotMatch(skillText, /Customers may request|Record the date|Watermark/);
  assert.equal(receipt.status, "Preview");
  assert.equal(receipt.verification.targetHost, "pending");
  assert.equal(receipt.proposalEvidence.sourceEntailment, "not-verified");
  assert.equal(receipt.proposalEvidence.steps[0].spans.length, 2);
  assert.ok(receipt.proposalEvidence.steps[0].spans.every((entry) => !Object.hasOwn(entry, "quote")));
});

test("refuses an invented, unapproved, or ambiguous original evidence span", () => {
  const { manifest, proposal, step } = fixture();
  const approved = step.evidence[0];
  step.evidence[0] = { ...approved, quote: "The return is always allowed." };
  assert.throws(() => preparePersonalProposal(manifest, proposal), /absent from approved source/);
  step.evidence[0] = { ...approved, sourceId: "private-archive" };
  assert.throws(() => preparePersonalProposal(manifest, proposal), /unapproved source/);
  step.evidence[0] = approved;
  manifest.sources[0].markdown += "\n" + policy;
  assert.throws(() => preparePersonalProposal(manifest, proposal), /ambiguous in approved source/);
  step.evidence[0] = { ...approved, quote: "# Quy định\r\n\r\n" + policy };
  assert.equal(preparePersonalProposal(manifest, proposal).plan.candidates[0].buildable, true);
  step.evidence.length = 0;
  assert.throws(() => preparePersonalProposal(manifest, proposal), /at least one exact evidence quote/);
});

test("an empty proposal is a reviewable plan with no synthetic sources or candidates", () => {
  const { manifest } = fixture();
  const { plan, evidence } = preparePersonalProposal(manifest, { jobs: [] });
  assert.deepEqual(plan.counts, { Create: 0, Reuse: 0, Update: 0, Blocked: 0 });
  assert.deepEqual(plan.candidates, []);
  assert.deepEqual(plan.sourceCoverage.availableSourceIds, ["guide", "policy"]);
  assert.equal(evidence.derivedSourceId, null);
  assert.deepEqual(evidence.steps, []);
});

test("a changed source snapshot, quote, action, or check invalidates an earlier approval", async () => {
  const first = fixture();
  const selected = select(preparePersonalProposal(first.manifest, first.proposal).plan);
  const changes = [
    ({ manifest }) => { manifest.sources[1].markdown += "\nNew material elsewhere."; },
    ({ step }) => { step.evidence[0].quote = "Only unopened items qualify."; },
    ({ step }) => { step.action = "Review the return date and the recorded condition."; },
    ({ step }) => { step.check = "The item qualifies only within fourteen days."; },
  ];
  for (const change of changes) {
    const current = fixture();
    change(current);
    const { plan } = preparePersonalProposal(current.manifest, current.proposal);
    assert.notEqual(plan.planHash, selected.planHash);
    await assert.rejects(buildPersonalProposal(current.manifest, current.proposal, selected), /Stale or mismatched/);
  }
  first.manifest.sources.reverse();
  first.step.evidence.reverse();
  assert.equal(preparePersonalProposal(first.manifest, first.proposal).plan.planHash, selected.planHash);
});

test("proposal reports failed compiler preflight without changing catalog dispositions", async () => {
  const { manifest, proposal, step } = fixture();
  proposal.jobs[0].name = "con";
  const nonportable = preparePersonalProposal(manifest, proposal).plan.candidates[0];
  assert.equal(nonportable.buildable, false);
  assert.match(nonportable.buildPreflight.reason, /portable skill name/);
  proposal.jobs[0].name = "returns-eligibility";
  step.action += "\nUnexpected second line.";
  const { plan } = preparePersonalProposal(manifest, proposal);
  assert.equal(plan.candidates[0].disposition, "Create");
  assert.equal(plan.candidates[0].buildable, false);
  assert.match(plan.candidates[0].buildPreflight.reason, /numbered action/);
  await assert.rejects(buildPersonalProposal(manifest, proposal, select(plan)), /numbered action/);
  proposal.jobs[0].requiredCapabilities.push("returns-admin");
  const blocked = preparePersonalProposal(manifest, proposal).plan.candidates[0];
  assert.equal(blocked.disposition, "Blocked");
  assert.equal(blocked.buildable, false);
  assert.equal(blocked.buildPreflight.status, "not-applicable");
});

test("exact catalog Reuse and explicitly approved append-only Update share the existing compiler", async () => {
  const { manifest, proposal } = fixture();
  const sop = [
    "## Returns eligibility", "Trigger: " + trigger, "Outcome: " + outcome, "1. " + action, "Check: " + check,
  ].join("\n");
  const original = discoverPersonalRequest({
    ...manifest.request, goal: "Returns eligibility", sources: [{ id: "sop", revision: "v1", markdown: sop }],
  });
  const oldPlan = planFromEnvelope(original);
  const oldCandidate = oldPlan.candidates[0];
  const prior = await buildPersonalSkill(original, select(oldPlan));
  manifest.catalog = [{
    id: "catalog-returns", revision: "v1", name: oldCandidate.name, trigger, outcome,
    rules: oldCandidate.requiredRules, capabilities: [],
    base: { skillText: prior.skillText, sha256: prior.receipt.skillSha256 },
  }];

  const reused = preparePersonalProposal(manifest, proposal).plan.candidates[0];
  assert.equal(reused.disposition, "Reuse");
  assert.equal(reused.buildable, false);
  const appended = structuredClone(proposal);
  appended.jobs[0].steps.push({
    action: "Record the date and condition in the proposed decision.",
    check: "The decision contains the date and condition.",
    evidence: [{ sourceId: "guide", quote: guidance }],
  });
  const plan = preparePersonalProposal(manifest, appended).plan;
  assert.equal(plan.candidates[0].disposition, "Update");
  assert.equal(plan.candidates[0].buildable, true);
  await assert.rejects(buildPersonalProposal(manifest, appended, select(plan)), /explicit approval/);
  const selected = { ...select(plan), baseSha256: prior.receipt.skillSha256 };
  const { receipt } = await buildPersonalProposal(manifest, appended, selected);
  assert.equal(receipt.updateBase.sha256, prior.receipt.skillSha256);
  assert.deepEqual(receipt.updateBase.preservedChecks, [check]);

  appended.jobs[0].steps[0].action = "Approve the return without checking the condition.";
  const modified = preparePersonalProposal(manifest, appended).plan.candidates[0];
  assert.equal(modified.disposition, "Update");
  assert.equal(modified.buildable, false);
  assert.match(modified.buildPreflight.reason, /must preserve the exact base skill/);
});
