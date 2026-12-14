#!/usr/bin/env node
// Offline acceptance on synthetic data. Only run against trusted release directories.
// A checksum beside a ZIP detects corruption, it does not authenticate a publisher.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { verifyInstallation } from "../lib/personal/install.mjs";
import { sha256 } from "../lib/skillfile.mjs";
import { zipEntries } from "../lib/zip.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const M1 = "885ab01ececae9b7655c069bf2af22b9e2bb3a727ba406a0c681705665b35dca"; // 513a1a8
const zipName = "personal-skill-factory.zip";
const run = promisify(execFile);
const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const entries = (bytes) => zipEntries(bytes, { match: /.*/, maxBytes: 2 * 1024 * 1024 });
const node = async (cwd, script, ...args) =>
  (await run(process.execPath, [script, ...args], { cwd, timeout: 20_000 })).stdout;

async function extract(dir, target, expected) {
  const zip = await readFile(join(dir, zipName));
  const digest = sha256(zip);
  assert.equal((await readFile(join(dir, "SHA256SUMS"), "utf8")).trimEnd(), digest + "  " + zipName,
    "Installer checksum mismatch");
  if (expected) assert.equal(digest, expected, "Expected the exact M1 installer");
  for (const { name, data } of entries(zip)) {
    assert.match(name, /^personal-skill-factory\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/);
    const file = join(target, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data, { flag: "wx" });
  }
  return join(target, "personal-skill-factory");
}

function installed(dir) {
  return (...args) => node(dir, "bin/personal-skill-factory.mjs", ...args);
}

async function build(cli, work, label, manifest, factoryVersion, proposal) {
  const extra = proposal ? [proposal.path] : [];
  const { plan, evidence } = JSON.parse(await cli("prepare", manifest, ...extra));
  assert.equal(plan.factoryVersion, factoryVersion);
  assert.deepEqual(plan.candidates.map(c => [c.name, c.disposition]), [["blender-glb-export", "Create"]]);
  const selection = join(work, label + "-selection.json");
  const selected = { planHash: plan.planHash, candidateId: plan.candidates[0].id };
  let choice = selected;
  if (proposal) {
    assert.equal(evidence.steps.length, 2);
    selected.reviewedStepIds = evidence.steps.map(step => step.sectionId);
    const transcript = [];
    choice = await proposal.review({ plan, evidence }, () => true, line => transcript.push(line));
    const shown = transcript.join("\n");
    for (const step of evidence.steps) {
      assert.ok(shown.includes(step.action) && shown.includes(step.check) && shown.includes(step.spans[0].quote));
    }
    assert.deepEqual(choice.selections, [{ candidateId: selected.candidateId, reviewedStepIds: selected.reviewedStepIds }]);
  }
  await writeFile(selection, JSON.stringify(choice));
  const out = join(work, label);
  await cli("build", manifest, selection, out, ...extra);
  const receipt = await readJson(join(out, "result/receipt.json"));
  assert.equal(receipt.factoryVersion, factoryVersion);
  assert.equal(receipt.planHash, selected.planHash);
  assert.equal(receipt.status, "Preview");
  assert.equal(receipt.skills.length, 1);
  const [skill] = receipt.skills;
  assert.equal(skill.candidateId, selected.candidateId);
  assert.equal(skill.verification.targetHost, "pending");
  const zip = await readFile(join(out, "result/skills/blender-glb-export.zip"));
  assert.equal(sha256(zip), skill.archiveSha256);
  const files = entries(zip);
  assert.deepEqual(files.map(file => file.name), ["blender-glb-export/SKILL.md"]);
  const text = files[0].data.toString("utf8");
  assert.equal(sha256(text), skill.skillSha256);
  assert.match(text, /catalog\.glb/);
  assert.doesNotMatch(text, /KYC|identity document|customer onboarding/i);
  if (proposal) {
    assert.match(text, /asset approval/i);
    assert.equal(skill.proposalEvidence.steps.length, 2);
    assert.deepEqual(skill.reviewedStepIds, selected.reviewedStepIds);
  }
  return { zip, selection, skill };
}

async function checkPortal(dir, example, factoryVersion, sop) {
  const { createLocalPortal } = await import(pathToFileURL(join(dir, "apps/factory-web/server.mjs")));
  const server = createLocalPortal();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const origin = "http://127.0.0.1:" + server.address().port;
    const call = async (path, body) => {
      const response = await fetch(origin + path, {
        ...(body && { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify(body) }),
        redirect: "error", signal: AbortSignal.timeout(10_000),
      });
      assert.equal(response.status, 200, path);
      return response;
    };
    for (const path of ["/", "/app.js", "/style.css"]) assert.ok((await (await call(path)).text()).length);
    assert.deepEqual(await (await call("/example.json")).json(), example);
    const { handle, plan } = await (await call("/api/plan", example)).json();
    assert.equal(plan.factoryVersion, factoryVersion);
    assert.deepEqual(plan.candidates.map(c => c.name), ["blender-glb-export"]);
    const selection = { handle, planHash: plan.planHash, candidateId: plan.candidates[0].id };
    const response = await call("/api/build", selection);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), sop.zip);
    assert.equal(response.headers.get("x-archive-sha256"), sop.skill.archiveSha256);
    const receiptId = response.headers.get("x-receipt-id");
    assert.ok(receiptId);
    const receipt = await (await call("/api/receipt", { ...selection, receiptId })).json();
    assert.equal(receipt.factoryVersion, factoryVersion);
    assert.equal(receipt.planHash, plan.planHash);
    assert.equal(receipt.status, "Preview");
    assert.equal(receipt.skills[0].skillSha256, sop.skill.skillSha256);
    assert.equal(receipt.skills[0].archiveSha256, sop.skill.archiveSha256);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

async function verify(work, candidate, previous) {
  const here = verifyInstallation();
  if (!candidate && here === null) {
    candidate = join(work, "package");
    await node(root, "tools/package-personal-factory.mjs", candidate);
  }
  const dir = candidate ? await extract(resolve(candidate), join(work, "current")) : root;
  const cli = installed(dir);
  const { factoryVersion } = JSON.parse(await cli("--verify"));
  assert.match(factoryVersion, /^[a-f0-9]{64}$/);
  const example = await readJson(join(dir, "apps/factory-web/example.json"));
  const { goal, host, capabilities } = example;
  const request = { id: "operations", ownerId: "synthetic", goal, host, capabilities };
  const save = async (file, value) => {
    const path = join(work, file);
    await writeFile(path, typeof value === "string" ? value : JSON.stringify(value));
    return path;
  };
  const sources = [{ id: "studio", path: "studio notes.md" }];
  const original = example.sources[0].markdown;
  await save(sources[0].path, original);
  const manifest = await save("manifest.json", { request, sources });
  let baseline, before, previousVersion;
  if (previous) {
    const old = await extract(resolve(previous), join(work, "previous"), M1);
    baseline = installed(old);
    previousVersion = (await readJson(join(old, "factory-version.json"))).digest;
    assert.notEqual(previousVersion, factoryVersion);
    before = await build(baseline, work, "before", manifest, previousVersion);
    const stale = join(work, "stale");
    await assert.rejects(cli("build", manifest, before.selection, stale), /Stale or mismatched plan/);
    await assert.rejects(stat(stale), { code: "ENOENT" });
  }
  const sop = await build(cli, work, "sop", manifest, factoryVersion);
  await checkPortal(dir, example, factoryVersion, sop);
  await save("conflict.md", original.replace("Export only the delivery collection", "Export every scene"));
  const conflict = await save("conflict.json", { request, sources: [...sources, { id: "other", path: "conflict.md" }] });
  await assert.rejects(cli("prepare", conflict), /Conflicting SOP/);

  // Fixed synthetic proposal and synthetic approval. Live agent acceptance is separate.
  const steps = [
    ["Check asset approval before Blender export.", "The delivery collection has recorded asset approval.",
      "Our studio requires written asset approval for every Blender delivery collection before export."],
    ["Export only the approved meshes as catalog.glb.", "The reopened file contains only the approved meshes.",
      "Save approved meshes only to catalog.glb and reopen it to ensure no other meshes are included."],
  ].map(([action, check, quote]) => ({ action, check, evidence: [{ sourceId: "notes", quote }] }));
  const unrelated = "KYC requires an identity document.";
  await save("notes.txt", [...steps.map(s => s.evidence[0].quote), unrelated].join("\n"));
  const notes = await save("notes.json", { version: 1, request: { ...request, allowedSkillNames: ["blender-glb-export"] },
    sources: [{ id: "notes", path: "notes.txt", use: "proposal" }] });
  const proposal = { version: 1, jobs: [{
    name: "blender-glb-export", trigger: "The Blender delivery collection is ready for export.",
    outcome: "A verified catalog.glb file.", requiredCapabilities: capabilities, steps,
  }] };
  const { collectReview } = await import(pathToFileURL(join(dir, "lib/personal/review.mjs")));
  const prose = await build(cli, work, "prose", notes, factoryVersion,
    { path: await save("proposal.json", proposal), review: collectReview });
  // The quote is real. The test operator must see and reject it on semantic grounds.
  steps[0].evidence[0].quote = unrelated;
  const wrong = JSON.parse(await cli("prepare", notes, await save("wrong.json", proposal)));
  const shown = [];
  await assert.rejects(collectReview(wrong, () => !shown.join("\n").includes(unrelated),
    line => shown.push(line)), /No candidate approved/);
  assert.ok(shown.join("\n").includes(unrelated));
  if (previous) {
    const rollback = await build(baseline, work, "rollback", manifest, previousVersion);
    assert.deepEqual(rollback.zip, before.zip);
    assert.deepEqual(await readFile(join(work, sources[0].path), "utf8"), original);
  }
  return { platform: process.platform, factoryVersion, sopArchive: sop.skill.archiveSha256,
    proposalArchive: prose.skill.archiveSha256, portalParity: true, conflictRejected: true,
    syntheticReviewRejectedUnrelatedQuote: true,
    upgradeAndRollback: previous ? { previousVersion, staleRejected: true, restored: true } : "not requested" };
}

const [candidate, previous, ...rest] = process.argv.slice(2);
if (rest.length || candidate?.startsWith("-") || previous?.startsWith("-")) {
  throw new Error("Usage: node tools/verify-operations.mjs [trusted-package-directory [m1-package-directory]]");
}
const work = await mkdtemp(join(tmpdir(), "skill factory "));
try {
  console.log(JSON.stringify(await verify(work, candidate, previous), null, 2));
} finally {
  await rm(work, { recursive: true, force: true, maxRetries: 3 });
}
