import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { sha256 } from "../lib/skillfile.mjs";
import { zipEntries } from "../lib/zip.mjs";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const node = (script, ...args) => run(process.execPath, [script, ...args], { timeout: 15_000 });
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));

async function install(t) {
  const folder = await mkdtemp(join(tmpdir(), "verify factory "));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const dir = join(folder, "personal-skill-factory");
  const tool = join(dir, "bin/personal-skill-factory.mjs");
  const metadata = join(dir, "factory-version.json");
  const manifest = join(folder, "manifest.json");
  const output = join(folder, "output");
  const selection = join(folder, "selection.json");
  await node(join(root, "tools/package-personal-factory.mjs"), join(folder, "release"));
  const bytes = await readFile(join(folder, "release/personal-skill-factory.zip"));
  for (const { name, data } of zipEntries(bytes, { match: /.*/, maxBytes: bytes.length })) {
    const file = join(folder, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data);
  }
  const example = await readJson(join(dir, "apps/factory-web/example.json"));
  const { goal, host, capabilities } = example;
  await writeFile(join(folder, "studio.md"), example.sources[0].markdown);
  await writeFile(manifest, JSON.stringify({ request: { id: "sample", ownerId: "fixture", goal, host, capabilities },
    sources: [{ id: "sample", path: "studio.md" }] }));
  const { plan } = JSON.parse((await node(tool, "prepare", manifest)).stdout);
  await writeFile(selection, JSON.stringify({ planHash: plan.planHash, candidateId: plan.candidates[0].id }));
  return { dir, tool, metadata, manifest, output, selection, plan, example, folder };
}

test("changed installed bytes fail before writing a result, including prepare and verification", async (t) => {
  const { dir, tool, manifest, selection, output, plan } = await install(t);
  await writeFile(join(dir, "SKILL.md"), "changed");
  await assert.rejects(node(tool, "build", manifest, selection, output), /Factory installation/);
  await assert.rejects(stat(output), { code: "ENOENT" });
  await assert.rejects(node(tool, "prepare", manifest), /Factory installation/);
  await assert.rejects(node(tool, "--verify"), /Factory installation/);
  assert.match(plan.factoryVersion, /^[a-f0-9]{64}$/);
});

test("review and build outputs cannot invalidate the installer, including through a linked directory", async (t) => {
  const { dir, tool, manifest, selection, folder } = await install(t);
  const paths = [join(dir, "draft"), join(dir, "apps/factory-web/result")];
  if (process.platform !== "win32") {
    await symlink(dir, join(folder, "alias"), "dir");
    paths.push(join(folder, "alias/draft"));
  }
  for (const path of paths) {
    await assert.rejects(node(tool, "review", manifest, path), /outside the Factory installation/);
    await assert.rejects(node(tool, "build", manifest, selection, path), /outside the Factory installation/);
    await assert.rejects(stat(path), { code: "ENOENT" });
  }
  await node(tool, "--verify");
  const added = join(dir, "lib/extra.mjs");
  await writeFile(added, "extra");
  await assert.rejects(node(tool, "--verify"), /Factory installation/);
});

test("deleted or invented manifest entries, missing metadata, and a replaced release cannot reuse approval", async (t) => {
  const { dir, tool, manifest, selection, output, metadata, plan, folder } = await install(t);
  const revision = await readJson(metadata);
  assert.deepEqual(JSON.parse((await node(tool, "--verify")).stdout), { factoryVersion: revision.digest });
  const save = async (files) => writeFile(metadata, JSON.stringify({
    version: 1, digest: sha256(JSON.stringify(files)), files,
  }, null, 2) + "\n");
  const incomplete = { ...revision.files };
  delete incomplete["SKILL.md"];
  await save(incomplete);
  await assert.rejects(node(tool, "prepare", manifest), /Factory installation/);
  await save({ ...revision.files, "../studio.md": sha256("unlisted") });
  await assert.rejects(node(tool, "--verify"), /Factory installation/);
  await rm(metadata);
  await assert.rejects(node(tool, "prepare", manifest), /Factory installation/);
  const skill = join(dir, "SKILL.md");
  const replacement = (await readFile(skill, "utf8")) + "\nNew revision.\n";
  await writeFile(skill, replacement);
  await save({ ...revision.files, "SKILL.md": sha256(replacement) });
  const next = JSON.parse((await node(tool, "prepare", manifest)).stdout).plan;
  assert.notEqual(plan.factoryVersion, next.factoryVersion);
  assert.notEqual(plan.planHash, next.planHash);
  await assert.rejects(node(tool, "build", manifest, selection, output), /Stale or mismatched plan/);
  await assert.rejects(stat(output), { code: "ENOENT" });
  await rm(skill);
  await assert.rejects(node(tool, "--verify"), /Factory installation/);
  if (process.platform !== "win32") {
    await writeFile(join(folder, "other.md"), replacement);
    await symlink(join(folder, "other.md"), skill);
    await assert.rejects(node(tool, "--verify"), /Factory installation/);
  }
});

test("installed portal binds a receipt to its exact successful selection and rechecks files while running", async (t) => {
  const { dir, plan: cli, example } = await install(t);
  const { createLocalPortal } = await import(pathToFileURL(join(dir, "apps/factory-web/server.mjs")));
  const server = createLocalPortal();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const post = (path, data) => fetch(origin + "/api/" + path, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(data), signal: AbortSignal.timeout(10_000),
  });
  try {
    const { plan, handle } = await (await post("plan", example)).json();
    assert.equal(plan.factoryVersion, cli.factoryVersion);
    const selection = { handle, planHash: plan.planHash, candidateId: plan.candidates[0].id };
    assert.equal((await post("receipt", selection)).status, 404);
    assert.equal((await post("build", { ...selection, selections: [] })).status, 422);
    assert.equal((await post("build", { ...selection, planHash: "0".repeat(64) })).status, 422);
    const response = await post("build", selection);
    assert.equal(response.status, 200);
    const archive = Buffer.from(await response.arrayBuffer());
    const receiptId = response.headers.get("x-receipt-id");
    assert.match(receiptId, /^[a-f0-9]{48}$/);
    const query = { ...selection, receiptId };
    assert.equal((await post("receipt", { ...query, selections: [] })).status, 422);
    for (const patch of [{ candidateId: "fake" }, { planHash: "fake" }, { baseSha256: "fake" }, { receiptId: "fake" }]) {
      assert.equal((await post("receipt", { ...query, ...patch })).status, 404);
    }
    const receipt = await (await post("receipt", query)).json();
    assert.equal(receipt.factoryVersion, plan.factoryVersion);
    assert.equal(receipt.planHash, plan.planHash);
    assert.equal(receipt.skills.length, 1);
    assert.equal(receipt.skills[0].planHash, plan.planHash);
    assert.equal(receipt.skills[0].candidateId, selection.candidateId);
    assert.equal(receipt.skills[0].archiveSha256, sha256(archive));
    assert.doesNotMatch(JSON.stringify(receipt), /KYC|identity document/i);
    await writeFile(join(dir, "apps/factory-web/public/app.js"), "changed");
    for (const response of [await post("plan", example), await post("build", selection)]) {
      assert.equal(response.status, 422);
      assert.match((await response.json()).error, /Factory installation/);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
