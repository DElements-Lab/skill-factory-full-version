// The caller supplies authenticated request metadata, an owner-visible catalog, and
// rule-labelled, atomic source passages. This stage only plans from that snapshot.
import { parseSkill, sha256, SLUG_RE } from "../skillfile.mjs";

function list(value, field) {
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`);
  return value;
}

function text(value, field) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${field} must be nonempty text`);
  return value.trim();
}

function strings(values, field) {
  return [...new Set(list(values, field).map((value) => text(value, field)))].sort();
}

function byId(rows, field) {
  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.id)) throw new TypeError(`duplicate ${field} id: ${row.id}`);
    seen.add(row.id);
  }
  return rows.sort((a, b) => compare(a.id, b.id));
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function jobFields(row) {
  const name = text(row.name, "name");
  if (!SLUG_RE.test(name)) throw new TypeError(`invalid skill name: ${name}`);
  return { name, trigger: text(row.trigger, "trigger"), outcome: text(row.outcome, "outcome") };
}

function jobKey(job) {
  const normalize = (value) => value.trim().replace(/\s+/gu, " ").toLowerCase();
  return JSON.stringify([normalize(job.trigger), normalize(job.outcome)]);
}

function readSnapshot(input) {
  if (input?.version !== undefined && input.version !== 1) throw new TypeError("unsupported input version");
  const r = input.request;
  const request = {
    id: text(r.id, "request.id"), ownerId: text(r.ownerId, "request.ownerId"),
    goal: text(r.goal, "request.goal"), host: text(r.host, "request.host"),
    capabilities: strings(r.capabilities, "request.capabilities"),
    allowedSourceIds: strings(r.allowedSourceIds, "request.allowedSourceIds"),
    jobs: list(r.jobs, "request.jobs").map((row) => ({
      ...jobFields(row),
      requiredCapabilities: strings(row.requiredCapabilities, "requiredCapabilities"),
      requiredRules: strings(row.requiredRules, "requiredRules"),
      acceptanceCases: strings(row.acceptanceCases, "acceptanceCases"),
    })),
  };
  request.jobs.sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b)));

  const allowed = new Set(request.allowedSourceIds);
  const sources = [];
  for (const source of list(input.sources, "sources")) {
    const id = text(source.id, "source.id");
    if (!allowed.has(id)) continue;
    const revision = text(source.revision, "source.revision");
    const sections = list(source.sections, "source.sections").map((section) => {
      if (typeof section.text !== "string") throw new TypeError("section.text must be a string");
      const locator = section.locator === undefined ? {} : { locator: text(section.locator, "section.locator") };
      return { id: text(section.id, "section.id"), rules: strings(section.rules, "section.rules"), text: section.text, ...locator };
    });
    const normalized = { id, revision, sections: byId(sections, "section") };
    if (source.sourceDigest !== undefined) {
      if (typeof source.sourceDigest !== "string" || !/^[a-f0-9]{64}$/.test(source.sourceDigest)) {
        throw new TypeError("source.sourceDigest must be a lowercase SHA-256 digest");
      }
      normalized.sourceDigest = source.sourceDigest;
    }
    sources.push(normalized);
  }
  const catalog = list(input.catalog, "catalog").map((row) => {
    const entry = {
      id: text(row.id, "catalog.id"), revision: text(row.revision, "catalog.revision"), ...jobFields(row),
      capabilities: strings(row.capabilities, "catalog.capabilities"), rules: strings(row.rules, "catalog.rules"),
    };
    if (row.base !== undefined) {
      if (typeof row.base?.skillText !== "string" || sha256(row.base.skillText) !== row.base.sha256) {
        throw new TypeError("Catalog base digest must match the supplied skill text");
      }
      const parsed = parseSkill(row.base.skillText);
      if (!parsed.ok || parsed.errors.length || parsed.fields.name !== entry.name) {
        throw new TypeError("Catalog base skill name and valid frontmatter must match the entry");
      }
      entry.baseSha256 = row.base.sha256;
    }
    return entry;
  });
  return { request, sources: byId(sources, "source"), catalog: byId(catalog, "catalog") };
}

function groupJobs(jobs) {
  const groups = new Map();
  for (const job of jobs) {
    const key = jobKey(job);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(job);
  }
  return [...groups].map(([key, rows]) => {
    const union = (field) => [...new Set(rows.flatMap((row) => row[field]))].sort();
    return {
      key, name: rows[0].name, names: [...new Set(rows.map((row) => row.name))],
      trigger: rows[0].trigger, outcome: rows[0].outcome,
      requiredCapabilities: union("requiredCapabilities"), requiredRules: union("requiredRules"),
      acceptanceCases: union("acceptanceCases"),
    };
  });
}

function bindEvidence(job, sources) {
  const evidence = [];
  const gaps = [];
  const required = new Set(job.requiredRules);
  for (const rule of required) {
    const texts = new Set();
    for (const source of sources) {
      for (const section of source.sections) {
        if (!section.rules.includes(rule) || !section.text.trim()) continue;
        // An excerpt tagged with an out-of-scope rule needs a narrower passage.
        if (section.rules.some((tag) => !required.has(tag))) continue;
        texts.add(section.text.trim().replace(/\s+/gu, " "));
        evidence.push({
          rule, sourceId: source.id, sourceRevision: source.revision, sectionId: section.id,
          text: section.text, sha256: sha256(section.text), ...(section.locator === undefined ? {} : { locator: section.locator }),
        });
      }
    }
    if (texts.size === 0) gaps.push(`Missing scoped evidence for ${rule}.`);
    if (texts.size > 1) gaps.push(`Different passages for ${rule} need review.`);
  }
  return { evidence, gaps };
}

function assess(job, groups, request, sources, catalog, sourceCoverage) {
  const { evidence, gaps } = bindEvidence(job, sources);
  if (sourceCoverage.unavailableSourceIds.length) {
    gaps.push(`Selected sources unavailable: ${sourceCoverage.unavailableSourceIds.join(", ")}.`);
  }
  if (!job.requiredRules.length) gaps.push("The job has no source-backed rule.");
  if (!job.acceptanceCases.length) gaps.push("The job has no acceptance case.");
  const available = new Set(request.capabilities);
  const missing = job.requiredCapabilities.filter((cap) => !available.has(cap));
  if (missing.length) gaps.push(`Host lacks required capabilities: ${missing.join(", ")}.`);

  const overlapsName = (row) => job.names.includes(row.name) && jobKey(row) !== job.key;
  const overlapsGroup = groups.some((other) => other.key !== job.key && other.names.some((name) => job.names.includes(name)));
  if (overlapsGroup || catalog.some(overlapsName)) gaps.push("A different job uses the same skill name.");
  const matches = catalog.filter((row) => jobKey(row) === job.key);
  if (matches.length > 1) gaps.push("Multiple catalog skills match this trigger and outcome.");
  const target = matches.length === 1 ? matches[0] : null;
  if (target?.capabilities.some((cap) => !available.has(cap))) {
    gaps.push("The matching catalog skill needs capabilities unavailable on this host.");
  }
  const base = {
    id: sha256(JSON.stringify([request.ownerId, request.id, job.key])),
    name: job.name, trigger: job.trigger, outcome: job.outcome, requiredCapabilities: job.requiredCapabilities,
    requiredRules: job.requiredRules, acceptanceCases: job.acceptanceCases, evidence,
    catalogTarget: target && { id: target.id, revision: target.revision, name: target.name,
      ...(target.baseSha256 ? { baseSha256: target.baseSha256 } : {}) },
  };
  if (gaps.length) return { ...base, disposition: "Blocked", reason: gaps.join(" ") };
  if (!target) return { ...base, disposition: "Create", reason: "No catalog skill matches this trigger and outcome." };
  const complete = job.requiredRules.every((rule) => target.rules.includes(rule))
    && job.requiredCapabilities.every((cap) => target.capabilities.includes(cap));
  if (complete && (target.rules.length !== job.requiredRules.length ||
      target.capabilities.length !== job.requiredCapabilities.length)) {
    return { ...base, disposition: "Blocked", reason: "The catalog skill includes rules or capabilities outside this request." };
  }
  return complete
    ? { ...base, disposition: "Reuse", reason: "The catalog skill covers the requested job, rules and capabilities." }
    : { ...base, disposition: "Update", reason: "The matching catalog skill needs changes for the requested rules or capabilities." };
}

export function planPersonalSkills(input) {
  const { request, sources, catalog } = readSnapshot(input);
  const availableSourceIds = sources.map((source) => source.id);
  const available = new Set(availableSourceIds);
  const sourceCoverage = {
    availableSourceIds,
    unavailableSourceIds: request.allowedSourceIds.filter((id) => !available.has(id)),
  };
  const groups = groupJobs(request.jobs);
  const candidates = groups.map((group) => assess(group, groups, request, sources, catalog, sourceCoverage))
    .sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id));
  const counts = { Create: 0, Reuse: 0, Update: 0, Blocked: 0 };
  for (const candidate of candidates) counts[candidate.disposition]++;
  const plan = {
    version: 1, engineVersion: "personal-plan/1", requestId: request.id, ownerId: request.ownerId, goal: request.goal, host: request.host,
    requestHash: sha256(JSON.stringify(request)),
    sourceSnapshotHash: sha256(JSON.stringify(sources)), catalogSnapshotHash: sha256(JSON.stringify(catalog)),
    sourceCoverage, candidates, counts,
  };
  return { ...plan, planHash: sha256(JSON.stringify(plan)) };
}
