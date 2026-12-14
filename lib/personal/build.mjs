import { LIMITS, MAX_STEPS, renderSkill } from "./render-skill.mjs";
import { sha256 } from "../skillfile.mjs";
import { assertPersonalPackageInput, packagePersonalSkill } from "./package.mjs";
import { planFromEnvelope } from "./request.mjs";

const HASH = /^[0-9a-f]{64}$/;
const SOP_STEP = /^([1-9][0-9]*)\. ([^\r\n]+)(?:\r\n|\r|\n)Check: ([^\r\n]+)$/u;
const PROSE = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,'’()_%!?\-–—]*$/u;
const DOTTED_TOKEN = /[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+/gu;
const LOCAL_FILE = /^[\w-]+\.(?:blend|glb|gltf|obj|stl|csv|json|txt|md|png|jpe?g|svg|pdf|docx|xlsx|pptx)$/i;

function prose(value, field, limit) {
  if (value.length > limit || value !== value.trim() || value !== value.normalize("NFKC") || !PROSE.test(value)) {
    throw new Error(`${field} must be one reviewed plain-text line`);
  }
  for (const [token] of value.matchAll(DOTTED_TOKEN)) {
    if (!/^\d+\.\d+$/.test(token) && !LOCAL_FILE.test(token)) {
      throw new Error(`${field} contains an unsupported dotted name or address`);
    }
  }
  return value;
}

function authorizedSteps(candidate) {
  const byNumber = new Map();
  for (const passage of candidate.evidence) {
    if (passage.sha256 !== sha256(passage.text)) throw new Error("Evidence digest does not match");
    const pair = SOP_STEP.exec(passage.text);
    if (!pair || pair[0] !== passage.text) {
      throw new Error("Build requires each reviewed passage to contain a numbered action followed by Check: on its own line");
    }
    const n = Number(pair[1]);
    if (n > MAX_STEPS) throw new Error(`A personal skill supports at most ${MAX_STEPS} steps`);
    const action = prose(pair[2], "Action", LIMITS.do[1]);
    const check = prose(pair[3], "Check", LIMITS.check[1]);
    if (!candidate.acceptanceCases.includes(check)) throw new Error("The sourced check is absent from the approved cases");
    const previous = byNumber.get(n);
    if (previous && (previous.do !== action || previous.check !== check)) {
      throw new Error("More than one instruction claims the same step number");
    }
    const step = previous ?? { number: n, do: action, check, evidence: [] };
    step.evidence.push({ rule: passage.rule, sourceId: passage.sourceId, revision: passage.sourceRevision,
      sectionId: passage.sectionId, locator: passage.locator ?? null, sha256: passage.sha256 });
    byNumber.set(n, step);
  }
  const steps = [...byNumber.values()].sort((a, b) => a.number - b.number);
  if (!steps.length || steps.some((step, i) => step.number !== i + 1)) {
    throw new Error("Reviewed step numbers must be contiguous starting at one");
  }
  if (candidate.acceptanceCases.some((check) => !steps.some((step) => step.check === check))) {
    throw new Error("An approved acceptance case has no matching source check");
  }
  return steps;
}

/** Compile a selection and check its static build requirements without staging a package. */
export function preparePersonalBuild(input, selection) {
  if (!selection || !HASH.test(selection.planHash) || !HASH.test(selection.candidateId)
      || (selection.baseSha256 !== undefined && !HASH.test(selection.baseSha256))
      || Object.keys(selection).some((key) => !["planHash", "candidateId", "baseSha256"].includes(key))) {
    throw new Error("Expected selection with planHash, candidateId and optional Update baseSha256");
  }
  const plan = planFromEnvelope(input);
  if (plan.planHash !== selection.planHash) throw new Error("Stale or mismatched plan. Review the current plan again");
  const candidate = plan.candidates.find((c) => c.id === selection.candidateId);
  if (!candidate) throw new Error("Selected candidate does not belong to this plan");
  const isUpdate = candidate.disposition === "Update";
  if (isUpdate) {
    if (!candidate.catalogTarget?.baseSha256 || candidate.catalogTarget.baseSha256 !== selection.baseSha256) {
      throw new Error("Update requires explicit approval of the reviewed, digest-pinned base");
    }
  } else {
    if (candidate.disposition !== "Create") throw new Error(`A ${candidate.disposition} candidate cannot be built`);
    if (selection.baseSha256 !== undefined) throw new Error("Create selection cannot include an Update base");
  }

  const trigger = prose(candidate.trigger, "Trigger", LIMITS.when_to_use[1]);
  const outcome = prose(candidate.outcome, "Outcome", LIMITS.expected_result[1]);
  const steps = authorizedSteps(candidate);
  const card = {
    name: candidate.name, description: `Use this skill when the following trigger applies. ${trigger}`,
    when_to_use: [trigger], steps, expected_result: outcome,
    limits: ["Stop and report the first unmet check before continuing."],
  };
  const text = renderSkill(card);
  let updateBase;
  if (isUpdate) {
    const target = candidate.catalogTarget;
    const prior = input.catalog.find((entry) => entry.id.trim() === target.id).base.skillText;
    // Match every prior byte, including the trigger, limits, ordinal positions and checks.
    // Only sourced steps that extend the exact personal format can be appended in this pilot.
    const count = steps.findIndex((_, i) => renderSkill({ ...card, steps: steps.slice(0, i + 1) }) === prior) + 1;
    if (!count) throw new Error("Update must preserve the exact base skill, all original steps and their checks");
    if (count === steps.length) throw new Error("Update requires at least one new step after the preserved base");
    updateBase = { id: target.id, revision: target.revision, sha256: target.baseSha256,
      preservedChecks: steps.slice(0, count).map((step) => step.check) };
  }
  assertPersonalPackageInput({ name: candidate.name, text });
  return { plan, candidate, steps, text, updateBase };
}

/** Apply the same static compiler checks to SOPs and proposed jobs before review. */
export function planWithBuildability(input) {
  const plan = planFromEnvelope(input);
  const candidates = plan.candidates.map((candidate) => {
    if (candidate.disposition !== "Create" && candidate.disposition !== "Update") {
      return { ...candidate, buildable: false, buildPreflight: { status: "not-applicable" } };
    }
    const selection = { planHash: plan.planHash, candidateId: candidate.id };
    if (candidate.catalogTarget?.baseSha256) selection.baseSha256 = candidate.catalogTarget.baseSha256;
    try {
      preparePersonalBuild(input, selection);
      return { ...candidate, buildable: true, buildPreflight: { status: "passed" } };
    } catch (error) {
      return { ...candidate, buildable: false, buildPreflight: { status: "blocked", reason: error.message } };
    }
  });
  // Readiness is a report on the engine plan. The approval hash still names that engine plan.
  return { ...plan, candidates };
}

/** Package an explicitly selected procedure from a trusted local envelope. */
export async function buildPersonalSkill(input, selection) {
  const { plan, candidate, steps, text, updateBase } = preparePersonalBuild(input, selection);
  const { archive, skillText, skillSha256, archiveSha256 } = await packagePersonalSkill({ name: candidate.name, text });
  const receipt = {
    version: 1, status: "Preview", name: candidate.name, requestId: plan.requestId, ownerId: plan.ownerId,
    host: plan.host, planHash: plan.planHash, candidateId: candidate.id,
    sourceSnapshotHash: plan.sourceSnapshotHash, catalogSnapshotHash: plan.catalogSnapshotHash,
    steps: steps.map(({ number, check, evidence }) => ({ number, check, evidence })),
    ...(updateBase ? { updateBase } : {}),
    skillSha256, archiveSha256, verification: { sourceText: "matched", package: "validated", targetHost: "pending" },
  };
  return { archive, skillText, receipt };
}
