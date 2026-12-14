import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sha256 } from "../lib/skillfile.mjs";
import { zipEntries } from "../lib/zip.mjs";
import { buildPersonalSkill } from "../lib/personal/build.mjs";
import { planFromEnvelope } from "../lib/personal/request.mjs";

const path = fileURLToPath(new URL("./fixtures/personal-plan/blender.json", import.meta.url));
const cli = fileURLToPath(new URL("../bin/build-personal-skill.mjs", import.meta.url));
async function example() {
  const input = JSON.parse(await readFile(path, "utf8"));
  const job = input.request.jobs[0];
  for (const [index, id] of ["mesh-check", "catalog-export"].entries()) {
    const section = input.sources[0].sections.find((s) => s.id === id);
    section.text = `${index + 1}. ${section.text}\r\nCheck: ${job.acceptanceCases[index]}`;
  }
  return input;
}

function select(input, name = "blender-deliver-catalog-glb") {
  const plan = planFromEnvelope(input);
  return { planHash: plan.planHash, candidateId: plan.candidates.find((c) => c.name === name).id };
}

test("approved build renders exact sourced steps in procedure order and returns a static Preview", async () => {
  const input = await example();
  const selection = select(input);
  input.sources[0].sections.reverse();
  const { archive, skillText, receipt } = await buildPersonalSkill(input, selection);
  const [file] = zipEntries(archive, { match: /.*/, maxBytes: 32_768 });
  assert.equal(file.name, "blender-deliver-catalog-glb/SKILL.md");
  assert.equal(file.data.toString("utf8"), skillText);
  assert.equal(sha256(file.data), receipt.skillSha256);
  assert.equal(sha256(archive), receipt.archiveSha256);
  assert.equal(receipt.verification.targetHost, "pending");
  assert.equal(receipt.status, "Preview");
  assert.equal(receipt.planHash, selection.planHash);
  assert.deepEqual(receipt.steps.map((s) => s.evidence[0].sectionId), ["mesh-check", "catalog-export"]);
  assert.match(skillText, /1\. Check that the delivery collection/);
  assert.match(skillText, /2\. Export only the delivery collection as catalog\.glb using the project preset\.\n   Check: The GLB contains only meshes/);
  assert.doesNotMatch(skillText, /KYC|preview workflow|identity document/i);
});

test("build rechecks owner, source snapshot, candidate membership and catalog eligibility", async () => {
  const input = await example();
  const selected = select(input);
  input.request.ownerId = "different-owner";
  await assert.rejects(buildPersonalSkill(input, selected), /Stale or mismatched/);
  input.request.ownerId = "synthetic-member";
  input.sources[0].revision = "different-revision";
  await assert.rejects(buildPersonalSkill(input, selected), /Stale or mismatched/);
  const current = select(input);
  await assert.rejects(buildPersonalSkill(input, { ...current, candidateId: "0".repeat(64) }), /does not belong/);
  await assert.rejects(buildPersonalSkill(input, select(input, "blender-render-product-preview")), /Reuse/);
  input.catalog[0].rules = [];
  await assert.rejects(buildPersonalSkill(input, select(input, "blender-render-product-preview")), /digest-pinned base/);
  input.request.capabilities = [];
  await assert.rejects(buildPersonalSkill(input, select(input)), /Blocked/);
});

test("build rejects ambiguous ordering, unsupported prose, and a changed independent expectation", async () => {
  const input = await example();
  const section = input.sources[0].sections.find((s) => s.id === "catalog-export");
  const original = section.text;
  for (const [text, reason] of [
    [original.replace(/^2/, "4"), /contiguous/],
    [original.replace(/^2/, "1"), /same step number/],
    [original.split("\r\n")[0], /numbered action/],
    [original.replace("catalog.glb", "https://example.invalid"), /plain-text/],
    [original.replace("only meshes", "all meshes"), /absent from the approved cases/],
  ]) {
    section.text = text;
    await assert.rejects(buildPersonalSkill(input, select(input)), reason);
  }
  section.text = original;
  input.request.jobs[0].acceptanceCases.push("A different output was requested.");
  await assert.rejects(buildPersonalSkill(input, select(input)), /no matching source check/);
});

test("threshold and boundary check remain source-bound", async () => {
  const input = await example();
  const job = input.request.jobs[0];
  job.requiredRules = ["orders.threshold"];
  job.acceptanceCases = ["A forty five minute delay is flagged."];
  const [source] = input.sources;
  source.sections = [{ id: "delay", rules: job.requiredRules,
    text: `1. Flag an order delayed by more than thirty minutes.\nCheck: ${job.acceptanceCases[0]}` }];
  const selection = select(input);
  const { skillText } = await buildPersonalSkill(input, selection);
  assert.match(skillText, /more than thirty minutes\.\n   Check: A forty five minute delay is flagged/);
  source.sections[0].text = source.sections[0].text.replace("thirty", "sixty");
  await assert.rejects(buildPersonalSkill(input, selection), /Stale or mismatched/);
});

function cliBuild(request, selection, destination) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, request, selection, destination], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stderr }));
  });
}

test("CLI publishes one complete result under contention and preserves existing destinations", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sf-build-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = await example();
  const request = join(dir, "request.json");
  const selection = join(dir, "selection.json");
  const output = join(dir, "output");
  await writeFile(request, JSON.stringify(input));
  await writeFile(selection, JSON.stringify(select(input)));
  const attempts = await Promise.all([cliBuild(request, selection, output), cliBuild(request, selection, output)]);
  assert.deepEqual(attempts.map((attempt) => attempt.code).sort(), [0, 1], JSON.stringify(attempts));
  const result = join(output, "result");
  const receipt = JSON.parse(await readFile(join(result, "receipt.json"), "utf8"));
  assert.deepEqual((await readdir(result)).sort(), [`${receipt.name}.zip`, "receipt.json"]);
  assert.equal(sha256(await readFile(join(result, `${receipt.name}.zip`))), receipt.archiveSha256);
  const existing = join(dir, "existing");
  await mkdir(existing);
  assert.equal((await cliBuild(request, selection, existing)).code, 1);
  assert.deepEqual(await readdir(existing), []);
  await writeFile(selection, JSON.stringify({ ...select(input), planHash: "0".repeat(64) }));
  assert.equal((await cliBuild(request, selection, join(dir, "stale"))).code, 1);
  assert.deepEqual((await readdir(dir)).sort(), ["existing", "output", "request.json", "selection.json"]);
});
