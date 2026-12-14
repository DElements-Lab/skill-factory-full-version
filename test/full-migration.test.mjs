import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../bin/personal-skill-factory.mjs", import.meta.url));
const fixtures = fileURLToPath(new URL("./fixtures/migration/", import.meta.url));
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const requests = await readJson(join(fixtures, "requests.json"));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function invoke(cwd, ...args) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd, encoding: "utf8", timeout: 15_000,
  });
  if (result.error) throw result.error;
  return result;
}

function prepare(cwd, ...args) {
  const result = invoke(cwd, "prepare", "manifest.json", ...args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).plan;
}

function rejected(cwd, ...args) {
  const result = invoke(cwd, ...args);
  assert.equal(result.status, 1, result.stderr || result.stdout);
  assert.equal(result.stdout, "");
  if (args[0] === "build") assert.equal(existsSync(join(cwd, args[3])), false);
  return result.stderr.trim();
}

function summarize(plan) {
  return {
    counts: plan.counts,
    candidates: plan.candidates.map(({ name, disposition, acceptanceCases, requiredCapabilities }) =>
      ({ name, disposition, acceptanceCases, requiredCapabilities })),
  };
}

async function approvedBuild(cwd, plan, proposalArgs) {
  // M2 requires the operator to confirm the exact derived passages before export.
  // Keep the original artifact and rejection fixtures unchanged.
  const selections = plan.candidates.map(({ id, evidence }) => ({ candidateId: id,
    ...(proposalArgs.length && { reviewedStepIds: evidence.map(passage => passage.sectionId) }) }));
  const choice = selections.length === 1 ? selections[0] : { selections };
  await writeFile(join(cwd, "selection.json"), JSON.stringify({ planHash: plan.planHash, ...choice }));
  const result = invoke(cwd, "build", "manifest.json", "selection.json", "output", ...proposalArgs);
  assert.equal(result.status, 0, result.stderr);

  const output = join(cwd, "output/result");
  const receipt = await readJson(join(output, "receipt.json"));
  const skills = [];
  for (const row of receipt.skills) {
    const archive = await readFile(join(output, "skills", row.name + ".zip"));
    assert.equal(sha256(archive), row.archiveSha256);
    skills.push({
      name: row.name, status: row.status, skillSha256: row.skillSha256,
      archiveSha256: row.archiveSha256, verification: row.verification,
      sourceEntailment: row.proposalEvidence?.sourceEntailment ?? null,
    });
  }
  const bundleSha256 = selections.length > 1 ? sha256(await readFile(join(output, "bundle.zip"))) : null;
  assert.equal(bundleSha256, receipt.bundleSha256 ?? null);
  return { status: receipt.status, skills, bundleSha256 };
}

async function observe(cwd, scenario) {
  const { manifest, proposal } = structuredClone(requests[scenario]);
  const sourceName = manifest.sources[0].path;
  const source = join(cwd, sourceName);
  const input = join(cwd, "manifest.json");
  await copyFile(join(fixtures, sourceName), source);
  await writeFile(input, JSON.stringify(manifest));
  const proposalArgs = proposal ? ["proposal.json"] : [];
  if (proposal) await writeFile(join(cwd, proposalArgs[0]), JSON.stringify(proposal));

  const plan = prepare(cwd, ...proposalArgs);
  const built = await approvedBuild(cwd, plan, proposalArgs);
  const markdown = await readFile(source, "utf8");
  await writeFile(source, markdown + "\nThe studio reserves this note for internal use.\n");
  const staleApproval = rejected(cwd, "build", "manifest.json", "selection.json", "stale", ...proposalArgs);
  await writeFile(source, markdown);

  if (proposal) {
    const firstCitation = proposal.jobs[0].steps[0].evidence[0];
    const quote = firstCitation.quote;
    firstCitation.quote = "This sentence does not exist in the approved source.";
    await writeFile(join(cwd, proposalArgs[0]), JSON.stringify(proposal));
    const absentCitation = rejected(cwd, "prepare", "manifest.json", ...proposalArgs);
    firstCitation.quote = quote;
    await writeFile(join(cwd, proposalArgs[0]), JSON.stringify(proposal));
    await writeFile(source, markdown + "\n" + quote + "\n");
    const ambiguousCitation = rejected(cwd, "prepare", "manifest.json", ...proposalArgs);
    return { plan: summarize(plan), built, rejections: { staleApproval, absentCitation, ambiguousCitation } };
  }

  manifest.request.capabilities = [];
  await writeFile(input, JSON.stringify(manifest));
  const blocked = prepare(cwd);
  await writeFile(join(cwd, "selection.json"), JSON.stringify({
    planHash: blocked.planHash, candidateId: blocked.candidates[0].id,
  }));
  const missingCapability = rejected(cwd, "build", "manifest.json", "selection.json", "blocked");
  return { plan: summarize(plan), built, blocked: summarize(blocked), rejections: { staleApproval, missingCapability } };
}

// Captured from the pinned Full CLI. These hashes cover generated skills and bundles.
const baseline = await readJson(join(fixtures, "baseline-7876cca.json"));
for (const scenario of ["namedSop", "freeForm"]) {
  test(`migrated ${scenario} preserves the pinned Full CLI's observable behavior`, async (t) => {
    const work = await mkdtemp(join(tmpdir(), "full migration "));
    t.after(() => rm(work, { recursive: true, force: true }));
    assert.deepEqual(await observe(work, scenario), baseline.scenarios[scenario]);
  });
}
