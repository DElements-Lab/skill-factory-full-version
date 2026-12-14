// Public file boundary. The planner validates the normalized jobs, rules and catalog.
import { SLUG_RE, sha256 } from "../skillfile.mjs";

function record(value, fields, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected " + label + " object");
  if (Object.keys(value).some(field => !fields.includes(field))) throw new Error("Unexpected field in " + label);
  if (Object.hasOwn(value, "version") && value.version !== 1) throw new Error("Unsupported " + label + " version");
}

function string(value, label) {
  if (typeof value !== "string" || !value.trim() || !value.isWellFormed()) throw new Error("Invalid " + label);
}

export function checkManifest(manifest, useProposal) {
  record(manifest, ["version", "request", "sources", "catalogPath"], "manifest");
  const { request, sources } = manifest;
  record(request, ["id", "ownerId", "goal", "host", "capabilities", "allowedSkillNames"], "request");
  for (const key of ["id", "ownerId", "goal", "host"]) string(request[key], key);
  if (!Array.isArray(request.capabilities)) throw new Error("Expected capabilities array");
  for (const ability of request.capabilities) string(ability, "capability");
  const names = request.allowedSkillNames;
  if (names !== undefined && (!Array.isArray(names) || !names.length || new Set(names).size !== names.length ||
      names.some(name => typeof name !== "string" || !SLUG_RE.test(name)))) throw new Error("Invalid allowedSkillNames");
  if (manifest.catalogPath !== undefined) string(manifest.catalogPath, "catalogPath");
  if (!Array.isArray(sources) || !sources.length || sources.length > 8) throw new Error("Provide one to eight selected sources");
  const seen = new Set();
  for (const source of sources) {
    record(source, ["id", "path", "use"], "source");
    string(source.id, "source.id");
    string(source.path, "source.path");
    if (source.id !== source.id.trim() || seen.has(source.id)) throw new Error("Expected distinct trimmed source IDs");
    seen.add(source.id);
    if (source.use !== undefined && !["sop-only", "proposal"].includes(source.use)) throw new Error("Invalid source use");
    if (useProposal && source.use === "sop-only") throw new Error("A sop-only source cannot be used for proposals");
  }
}

export function checkScope(request, jobs) {
  if (request.allowedSkillNames && jobs.some(job => !request.allowedSkillNames.includes(job.name))) {
    throw new Error("Candidate outside the member's approved scope. Review the requested jobs again");
  }
}

export function checkProposal(proposal, request) {
  record(proposal, ["version", "jobs"], "proposal");
  if (!Array.isArray(proposal.jobs)) throw new Error("Expected proposal.jobs array");
  for (const job of proposal.jobs) {
    record(job, ["name", "trigger", "outcome", "requiredCapabilities", "steps"], "job");
    if (typeof job.name !== "string" || !SLUG_RE.test(job.name)) throw new Error("Invalid proposed skill name");
    if (!Array.isArray(job.steps)) throw new Error("Expected job.steps array");
    for (const step of job.steps) {
      record(step, ["action", "check", "evidence"], "step");
      if (!Array.isArray(step.evidence)) throw new Error("Expected step.evidence array");
      for (const citation of step.evidence) record(citation, ["sourceId", "quote"], "citation");
    }
  }
  checkScope(request, proposal.jobs);
}

// Include member file choices and grants even if two different documents have identical bytes.
export function bindManifest(manifest, prepared) {
  const sources = manifest.sources.map(({ id, path, use }) => [id, path, use]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const grant = [sources, manifest.catalogPath, manifest.request.allowedSkillNames?.toSorted()];
  const planHash = sha256(JSON.stringify(["member-v1", prepared.plan.planHash, grant]));
  const plan = { ...prepared.plan, planHash };
  return { ...prepared, plan, async build(selection) {
    const built = await prepared.build({ ...selection, planHash: prepared.plan.planHash });
    return { ...built, receipt: { ...built.receipt, planHash } };
  } };
}

export function select(value, plan, evidence) {
  if (value?.planHash !== plan.planHash) throw new Error("Stale or mismatched plan. Prepare and review it again");
  const many = Object.hasOwn(value, "selections");
  const fields = ["candidateId", "baseSha256", "reviewedStepIds"];
  record(value, ["version", "planHash", ...(many ? ["selections"] : fields)], "selection");
  const { version, planHash, ...single } = value;
  const rows = many ? value.selections : [single];
  if (!Array.isArray(rows) || !rows.length || rows.length > plan.candidates.length) {
    throw new Error("Select at least one distinct candidate from this plan");
  }
  const seen = new Set();
  return rows.map(row => {
    record(row, fields, "candidate selection");
    const { candidateId, baseSha256, reviewedStepIds } = row;
    const candidate = plan.candidates.find(c => c.id === candidateId);
    if (!candidate || seen.has(candidateId)) throw new Error("Expected distinct approved candidates from this plan");
    seen.add(candidateId);
    if (baseSha256 !== undefined && (typeof baseSha256 !== "string" || !/^[a-f0-9]{64}$/.test(baseSha256))) {
      throw new Error("Invalid baseSha256");
    }
    const expected = evidence.kind === "ai-derived-sop"
      ? evidence.steps.filter(step => step.name === candidate.name).map(step => step.sectionId) : undefined;
    if (JSON.stringify(expected) !== JSON.stringify(reviewedStepIds)) {
      throw new Error("Expected reviewedStepIds for exactly the proposed steps in order. Review the evidence again");
    }
    return { candidateId, planHash, ...(baseSha256 && { baseSha256 }), ...(expected && { reviewedStepIds: expected }) };
  });
}
