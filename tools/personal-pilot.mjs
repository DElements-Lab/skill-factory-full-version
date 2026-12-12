#!/usr/bin/env node
// The smoke run only reads the checked-in synthetic example.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPersonalSkill } from "../lib/personal/build.mjs";
import { discoverPersonalRequest } from "../lib/personal/discover.mjs";
import { planFromEnvelope } from "../lib/personal/request.mjs";
import { sha256 } from "../lib/skillfile.mjs";
import { zipEntries } from "../lib/zip.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));

function testLocalFactory() {
  const result = spawnSync(process.execPath, ["--test"], { cwd: repo, stdio: "inherit" });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

async function smoke(output) {
  // Resolve the real parent, including symlinks, before accepting an output location.
  const target = resolve(output);
  const dir = join(await realpath(dirname(target)), basename(target));
  const rel = relative(await realpath(repo), dir);
  if (!(isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep))) {
    throw new Error("Choose a new output directory outside the checkout");
  }
  const fixture = await readFile(join(repo, "apps/factory-web/example.json"), "utf8");
  // Re-review the synthetic input before allowing an edited example into a repository-readable artifact.
  assert.equal(sha256(fixture), "f621db0b187a6fc3cb8479f1a431f8d5b9181d95238401ee6fe07ae4e400c54d", "unreviewed pilot fixture");
  const example = JSON.parse(fixture);
  const input = discoverPersonalRequest({
    id: "synthetic-operator-pilot", ownerId: "synthetic-member", host: example.host,
    goal: example.goal, capabilities: example.capabilities,
    sources: example.sources.map(({ name, markdown }) => ({ id: name, revision: sha256(markdown), markdown })),
  });
  const plan = planFromEnvelope(input);
  assert.deepEqual(plan.counts, { Create: 1, Reuse: 0, Update: 0, Blocked: 0 });
  const [candidate] = plan.candidates;
  assert.equal(candidate.name, "blender-glb-export");
  assert.doesNotMatch(JSON.stringify(candidate), /KYC|identity verification|onboarding case/i);

  // This automatic approval is valid only for the specific synthetic case above.
  const { archive, receipt, skillText } = await buildPersonalSkill(input, { planHash: plan.planHash, candidateId: candidate.id });
  const entries = zipEntries(archive, { match: /.*/, maxBytes: 32_768 });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, "blender-glb-export/SKILL.md");
  assert.equal(entries[0].data.toString("utf8"), skillText);
  assert.equal(sha256(entries[0].data), receipt.skillSha256);
  assert.equal(sha256(archive), receipt.archiveSha256);
  assert.equal(receipt.status, "Preview");
  assert.match(skillText, /catalog\.glb/);
  assert.doesNotMatch(skillText, /KYC|identity verification|onboarding case/i);

  await mkdir(dir, { mode: 0o700 });
  try {
    const archiveName = "blender-glb-export.zip";
    const receiptFile = JSON.stringify(receipt, null, 2) + "\n";
    await writeFile(join(dir, archiveName), archive);
    await writeFile(join(dir, "receipt.json"), receiptFile);
    await writeFile(join(dir, "SHA256SUMS"), `${sha256(archive)}  ${archiveName}\n${sha256(receiptFile)}  receipt.json\n`);
    console.log("Synthetic Blender Preview built and checked.");
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

const [mode, output, ...rest] = process.argv.slice(2);
if (mode === "test" && output === undefined) testLocalFactory();
else if (mode === "smoke" && output && !rest.length) await smoke(output);
else {
  console.error("Usage: node tools/personal-pilot.mjs test | smoke <new-output-directory>");
  process.exitCode = 2;
}
