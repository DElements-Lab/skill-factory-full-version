import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { createLocalPortal } from "../apps/factory-web/server.mjs";
import { sha256 } from "../lib/skillfile.mjs";
import { zipEntries } from "../lib/zip.mjs";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const node = (script, ...args) => run(process.execPath, [script, ...args], { timeout: 15_000 });
const contents = (bytes) => zipEntries(bytes, { match: /.*/, maxBytes: 2 * 1024 * 1024 });

async function workspace(t) {
  const work = await mkdtemp(join(tmpdir(), "full skill factory "));
  t.after(() => rm(work, { recursive: true, force: true }));
  const json = async (name, value) => {
    const path = join(work, name);
    await writeFile(path, (name === "manifest.json" ? "\uFEFF" : "") + JSON.stringify(value), "utf8");
    return path;
  };
  const request = { id: "pilot", ownerId: "synthetic", goal: "Blender GLB export", host: "Codex",
    capabilities: ["blender.export-glb"] };
  const source = join(work, "studio handbook.md");
  const manifest = await json("manifest.json", { request, sources: [{ id: "handbook", path: "studio handbook.md" }] });
  return { work, json, source, manifest, request };
}

async function fromPortal(t, example) {
  const server = createLocalPortal();
  server.listen(0, "127.0.0.1");
  t.after(() => new Promise((done) => server.close(done)));
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const post = (path, body) => fetch(origin + path, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
  });
  const planned = await post("/api/plan", example);
  assert.equal(planned.status, 200);
  const { handle, plan } = await planned.json();
  const result = await post("/api/build", { handle, planHash: plan.planHash, candidateId: plan.candidates[0].id });
  assert.equal(result.status, 200);
  return Buffer.from(await result.arrayBuffer());
}

test("the extracted Full package uses the portal engine and binds approval to the package version", async (t) => {
  const { work, json, source, manifest } = await workspace(t);
  const packageDir = join(work, "installer");
  await node(join(root, "tools/package-personal-factory.mjs"), packageDir);
  const zip = await readFile(join(packageDir, "personal-skill-factory.zip"));
  const checksum = await readFile(join(packageDir, "SHA256SUMS"), "utf8");
  assert.equal(checksum, sha256(zip) + "  personal-skill-factory.zip\n");
  const installer = contents(zip);
  const members = installer.map(({ name }) => name);
  for (const expected of ["SKILL.md", "lib/personal/render-skill.mjs", "lib/personal/validate-skill.mjs",
    "config/personal/rules.tsv", "config/personal/rejected-repos.txt"]) {
    assert.ok(members.includes("personal-skill-factory/" + expected), expected);
  }
  assert.ok(members.every((name) => !/\/(?:\.harness|infra|prompts)\/|\/(?:agent|draft|model|publish|route|upstream|state)\.mjs$|\/factory\.json$/i.test(name)));
  for (const { name, data } of installer) {
    const path = join(work, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }
  const installed = join(work, "personal-skill-factory");
  assert.match(await readFile(join(installed, "SKILL.md"), "utf8"), /^---\nname: personal-skill-factory\n/);
  const binary = join(installed, "bin/personal-skill-factory.mjs");
  const example = JSON.parse(await readFile(join(root, "apps/factory-web/example.json"), "utf8"));
  await writeFile(source, example.sources[0].markdown);
  const { plan } = JSON.parse((await node(binary, "prepare", manifest)).stdout);
  const revision = JSON.parse(await readFile(join(installed, "factory-version.json"), "utf8"));
  assert.equal(plan.factoryVersion, revision.digest);
  assert.deepEqual(plan.candidates.map((candidate) => candidate.name), ["blender-glb-export"]);
  const selection = await json("selection.json", { planHash: plan.planHash, candidateId: plan.candidates[0].id });
  const dest = join(work, "output");
  await node(binary, "build", manifest, selection, dest);
  const archive = await readFile(join(dest, "result/skills/blender-glb-export.zip"));
  assert.deepEqual(archive, await fromPortal(t, example));
  await assert.rejects(node(binary, "build", manifest, selection, dest), /EEXIST/);
});

test("reviewed prose can yield a multi-skill set with per-skill evidence and stale approval refusal", async (t) => {
  const { work, json, manifest, source } = await workspace(t);
  const binary = join(root, "bin/personal-skill-factory.mjs");
  const first = "Export only the delivery collection as catalog.glb. Reopen the GLB in Blender to verify the approved meshes.";
  const second = "Record the project owner and delivery date in the handoff log. Confirm both fields appear in the log.";
  await writeFile(source, "Blender exports\n" + first + "\n\nHandoff\n" + second + "\n\nKYC\nKeep identity records private.\n");
  const job = (name, trigger, outcome, quote, check) => ({
    name, trigger, outcome, requiredCapabilities: [],
    steps: [{ action: quote.split(". ")[0] + ".", check, evidence: [{ sourceId: "handbook", quote }] }],
  });
  const proposal = await json("proposal.json", { jobs: [
    job("export-delivery-glb", "A delivery collection is ready", "A checked GLB file", first, "The GLB opens in Blender and contains the approved meshes."),
    job("log-handoff", "The team requests a handoff", "A recorded handoff", second, "The log shows the owner and date."),
  ] });
  const { plan, evidence } = JSON.parse((await node(binary, "prepare", manifest, proposal)).stdout);
  assert.equal(plan.counts.Create, 2);
  assert.ok(plan.candidates.every(({ buildable }) => buildable));
  const selection = await json("selection.json", { planHash: plan.planHash,
    selections: plan.candidates.map(({ id, name }) => ({ candidateId: id,
      reviewedStepIds: evidence.steps.filter(step => step.name === name).map(step => step.sectionId) })) });
  const dest = join(work, "output");
  await node(binary, "build", manifest, selection, dest, proposal);
  const files = contents(await readFile(join(dest, "result/bundle.zip")));
  assert.deepEqual(files.map(({ name }) => name).sort(), ["export-delivery-glb/SKILL.md", "log-handoff/SKILL.md"]);
  for (const file of files) {
    assert.doesNotMatch(file.data.toString("utf8"), /KYC|identity records/);
    const name = file.name.split("/")[0];
    const [individual] = contents(await readFile(join(dest, "result/skills", name + ".zip")));
    assert.deepEqual(individual, file);
  }
  const receipt = JSON.parse(await readFile(join(dest, "result/receipt.json"), "utf8"));
  assert.equal(receipt.skills.length, 2);
  assert.ok(receipt.skills.every((row) => row.proposalEvidence.steps.length === 1));
  await writeFile(source, first + "\n" + second);
  const stale = join(work, "stale");
  await assert.rejects(node(binary, "build", manifest, selection, stale, proposal), /Stale or mismatched plan/);
  await assert.rejects(readFile(join(stale, "result/receipt.json")), { code: "ENOENT" });
});
