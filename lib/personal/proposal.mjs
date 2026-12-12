import { MAX_STEPS } from "./render-skill.mjs";
import { sha256 } from "../skillfile.mjs";
import { buildPersonalSkill, preparePersonalBuild } from "./build.mjs";
import { planFromEnvelope } from "./request.mjs";

function list(value, field) {
  if (!Array.isArray(value)) throw new TypeError(field + " must be an array");
  return value;
}

function text(value, field) {
  if (typeof value !== "string" || !value.trim() || !value.isWellFormed()) {
    throw new TypeError(field + " must be nonempty, well-formed text");
  }
  return value;
}

function originalSources(input) {
  const sources = new Map();
  for (const source of list(input, "manifest.sources")) {
    const id = text(source?.id, "source.id");
    if (id !== id.trim()) throw new TypeError("Source IDs must be trimmed");
    if (sources.has(id)) throw new TypeError("Duplicate source ID: " + id);
    const { markdown } = source;
    if (typeof markdown !== "string" || !markdown.isWellFormed()) {
      throw new TypeError("Source Markdown must be well-formed text: " + id);
    }
    const sourceDigest = sha256(markdown);
    const revision = source.revision === undefined ? sourceDigest : text(source.revision, "source.revision").trim();
    sources.set(id, { id, revision, sourceDigest, markdown });
  }
  return sources;
}

function lineAt(source, offset) {
  return 1 + (source.slice(0, offset).match(/\r\n|\r|\n/g)?.length ?? 0);
}

function locateCitation(reference, sources) {
  const sourceId = text(reference?.sourceId, "step evidence sourceId");
  const source = sources.get(sourceId);
  if (!source) throw new Error("Step evidence cites an unapproved source: " + sourceId);
  const quote = text(reference.quote, "step evidence quote");
  const start = source.markdown.indexOf(quote);
  if (start < 0) throw new Error("Evidence quote is absent from approved source: " + sourceId);
  if (source.markdown.indexOf(quote, start + 1) >= 0) {
    throw new Error("Evidence quote is ambiguous in approved source: " + sourceId + ". Supply more exact context");
  }
  const end = start + quote.length;
  const startByte = Buffer.byteLength(source.markdown.slice(0, start));
  return {
    sourceId, revision: source.revision, sourceSha256: source.sourceDigest,
    startByte, endByte: startByte + Buffer.byteLength(quote),
    firstLine: lineAt(source.markdown, start), lastLine: lineAt(source.markdown, end - 1),
    sha256: sha256(quote), quote,
  };
}

function citationIdentity({ quote, ...locator }) {
  return locator;
}

function citationsFor(step, sources) {
  const references = list(step.evidence, "step.evidence");
  if (!references.length) throw new Error("Each proposed step needs at least one exact evidence quote");
  const spans = new Map();
  for (const reference of references) {
    const span = locateCitation(reference, sources);
    const key = JSON.stringify([span.sourceId, span.startByte, span.endByte]);
    spans.set(key, span);
  }
  return [...spans].sort(([a], [b]) => compare(a, b)).map(([, span]) => span);
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeProposal(manifest, proposal) {
  const sources = originalSources(manifest?.sources);
  const jobs = list(proposal?.jobs, "proposal.jobs");

  const jobKeys = new Set();
  const sections = [];
  const steps = [];
  const plannedJobs = jobs.map((job) => {
    const name = text(job?.name, "job.name").trim();
    const trigger = text(job.trigger, "job.trigger").trim();
    const outcome = text(job.outcome, "job.outcome").trim();
    const key = JSON.stringify([trigger, outcome].map((value) => value.toLowerCase().replace(/\s+/gu, " ")));
    if (jobKeys.has(key)) throw new Error("Consolidate proposal jobs with the same trigger and outcome");
    jobKeys.add(key);
    const requiredCapabilities = list(job.requiredCapabilities, "job.requiredCapabilities");
    const ordered = list(job.steps, "job.steps");
    if (!ordered.length || ordered.length > MAX_STEPS) {
      throw new Error("A proposed job needs between one and " + MAX_STEPS + " ordered steps");
    }
    const requiredRules = [];
    const acceptanceCases = [];
    ordered.forEach((step, index) => {
      const number = index + 1;
      const action = text(step?.action, "step.action");
      const check = text(step.check, "step.check");
      const spans = citationsFor(step, sources);
      const procedure = number + ". " + action + "\nCheck: " + check;
      // Match the extractive path for byte-equivalent action/check pairs at the same ordinal.
      // This establishes exact rule identity across formats, never semantic equivalence.
      const rule = name + ".step." + String(number).padStart(4, "0") + "." + sha256(procedure);
      const sectionId = sha256(JSON.stringify([name, trigger, outcome, rule, spans.map(citationIdentity)]));
      sections.push({ id: sectionId, rules: [rule], locator: "Derived SOP step " + number, text: procedure });
      steps.push({ sectionId, name, number, action, check, spans });
      requiredRules.push(rule);
      acceptanceCases.push(check);
    });
    return { name, trigger, outcome, requiredCapabilities, requiredRules, acceptanceCases };
  });
  steps.sort((a, b) => compare(a.name, b.name) || a.number - b.number || compare(a.sectionId, b.sectionId));

  // Original bytes and proposal-derived instructions are distinct snapshots. The section ID
  // binds each derived step to its exact original source spans and their full-source digests.
  const derivedRevision = sha256(JSON.stringify(steps.map(({ sectionId }) => sectionId)));
  const derivedSourceId = sections.length ? "derived-sop:" + derivedRevision : null;
  if (sources.has(derivedSourceId)) throw new Error("Source ID is reserved for the derived SOP");
  const snapshots = [...sources.values()].map(({ id, revision, sourceDigest }) => ({
    id, revision, sourceDigest, sections: [],
  }));
  if (derivedSourceId) {
    snapshots.push({ id: derivedSourceId, revision: derivedRevision, sourceDigest: derivedRevision, sections });
  }
  const { id, ownerId, goal, host, capabilities } = manifest.request ?? {};
  const input = {
    version: 1,
    request: {
      id, ownerId, goal, host, capabilities, jobs: plannedJobs,
      allowedSourceIds: snapshots.map((source) => source.id),
    },
    sources: snapshots,
    catalog: manifest.catalog === undefined ? [] : manifest.catalog,
  };
  const evidence = { kind: "ai-derived-sop", derivedSourceId, sourceEntailment: "not-verified", steps };
  return { input, evidence };
}

/** Validate citations, plan from an approved local snapshot, and report static build readiness. */
export function preparePersonalProposal(manifest, proposal) {
  const { input, evidence } = normalizeProposal(manifest, proposal);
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
  return { input, plan: { ...plan, candidates }, evidence };
}

/** Recompute the proposal snapshot before compiling an expressly approved candidate. */
export async function buildPersonalProposal(manifest, proposal, selection) {
  const { input, evidence } = normalizeProposal(manifest, proposal);
  const built = await buildPersonalSkill(input, selection);
  const bySection = new Map(evidence.steps.map((step) => [step.sectionId, step]));
  const steps = built.receipt.steps.map((step) => ({
    number: step.number,
    spans: step.evidence.flatMap(({ sectionId }) => bySection.get(sectionId).spans.map(citationIdentity)),
  }));
  return {
    ...built,
    receipt: {
      ...built.receipt,
      proposalEvidence: {
        kind: evidence.kind, derivedSourceId: evidence.derivedSourceId, sourceEntailment: evidence.sourceEntailment, steps,
      },
    },
  };
}
