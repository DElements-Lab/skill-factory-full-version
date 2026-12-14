import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import test from "node:test";
import { createLocalPortal } from "../apps/factory-web/server.mjs";
import { zipEntries } from "../lib/zip.mjs";
import { sha256 } from "../lib/skillfile.mjs";

const fixture = JSON.parse(readFileSync(new URL("../apps/factory-web/example.json", import.meta.url), "utf8"));

async function portal(t, options) {
  const server = createLocalPortal(options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = "http://127.0.0.1:" + server.address().port;
  const post = (path, value, origin = url) => fetch(url + path, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(value),
  });
  return { url, post };
}

test("a member reviews a mixed handbook and downloads exactly the approved Blender Preview", async (t) => {
  const { url, post } = await portal(t);
  for (const asset of ["/", "/style.css", "/app.js", "/example.json"]) {
    const response = await fetch(url + asset);
    assert.equal(response.status, 200);
    assert.ok((await response.text()).length);
  }
  const planned = await post("/api/plan", fixture);
  assert.equal(planned.status, 200);
  const { handle, plan } = await planned.json();
  assert.equal(plan.counts.Create, 1);
  assert.equal(plan.candidates.length, 1);
  const [candidate] = plan.candidates;
  assert.equal(candidate.name, "blender-glb-export");
  assert.doesNotMatch(JSON.stringify(candidate.evidence), /KYC|identity document/i);

  const selection = { handle, planHash: plan.planHash, candidateId: candidate.id };
  const stale = await post("/api/build", { ...selection, planHash: "a".repeat(64) });
  assert.equal(stale.status, 422);
  const result = await post("/api/build", selection);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("x-skill-status"), "Preview");
  assert.equal(result.headers.get("content-disposition"), 'attachment; filename="blender-glb-export.zip"');
  const zip = Buffer.from(await result.arrayBuffer());
  assert.equal(sha256(zip), result.headers.get("x-archive-sha256"));
  const entries = zipEntries(zip, { match: /.*/, maxBytes: 64 * 1024 });
  assert.deepEqual(entries.map((entry) => entry.name), ["blender-glb-export/SKILL.md"]);
  assert.equal(sha256(entries[0].data), result.headers.get("x-skill-sha256"));
  assert.match(entries[0].data.toString(), /catalog\.glb/);
  assert.doesNotMatch(entries[0].data.toString(), /KYC|identity document/i);
});

test("the local API checks its plan handle, source selection and host capabilities", async (t) => {
  const { post } = await portal(t);
  assert.equal((await post("/api/plan", fixture, "https://example.org")).status, 403);
  assert.equal((await post("/api/build", { handle: "unknown" })).status, 404);
  assert.equal((await post("/api/plan", { ...fixture, sources: [] })).status, 400);
  const response = await post("/api/plan", { ...fixture, capabilities: [] });
  const { plan, handle } = await response.json();
  assert.equal(plan.counts.Blocked, 1);
  const denied = await post("/api/build", { handle, planHash: plan.planHash, candidateId: plan.candidates[0].id });
  assert.equal(denied.status, 422);
  assert.ok(denied.headers.get("content-type").startsWith("application/json"));
});

test("an operator-supplied catalog is reused and the browser cannot override it", async (t) => {
  const baseline = await portal(t);
  const { plan: first } = await (await baseline.post("/api/plan", fixture)).json();
  const [job] = first.candidates;
  const entry = { id: "local-glb", revision: "fixture-v1", name: job.name, trigger: job.trigger, outcome: job.outcome,
    capabilities: job.requiredCapabilities, rules: job.requiredRules };
  const { post } = await portal(t, { catalog: [entry] });
  const { handle, plan } = await (await post("/api/plan", { ...fixture, catalog: [] })).json();
  assert.equal(plan.counts.Reuse, 1);
  assert.equal(plan.counts.Create, 0);
  const denied = await post("/api/build", { handle, planHash: plan.planHash, candidateId: plan.candidates[0].id });
  assert.equal(denied.status, 422);
});

test("a member can inspect the pinned base and approve an append-only personal update", async (t) => {
  const original = structuredClone(fixture);
  original.sources[0].markdown = original.sources[0].markdown.split("\n2. Export")[0] + "\n";
  const baseline = await portal(t);
  const { handle: firstHandle, plan: first } = await (await baseline.post("/api/plan", original)).json();
  const [one] = first.candidates;
  const response = await baseline.post("/api/build", { handle: firstHandle, planHash: first.planHash, candidateId: one.id });
  assert.equal(response.status, 200);
  const [base] = zipEntries(Buffer.from(await response.arrayBuffer()), { match: /.*/, maxBytes: 64 * 1024 });
  const skillText = base.data.toString("utf8");
  const baseSha256 = sha256(base.data);
  const catalog = [{ id: " studio-glb ", name: one.name, revision: "v1", trigger: one.trigger, outcome: one.outcome,
    capabilities: one.requiredCapabilities, rules: one.requiredRules, base: { skillText, sha256: baseSha256 } }];
  const { post } = await portal(t, { catalog });
  const { handle, plan, updateBases } = await (await post("/api/plan", fixture)).json();
  const [two] = plan.candidates;
  assert.equal(two.disposition, "Update");
  assert.equal(updateBases[two.id], skillText);
  const selection = { handle, planHash: plan.planHash, candidateId: two.id };
  assert.equal((await post("/api/build", selection)).status, 422);
  assert.equal((await post("/api/build", { ...selection, baseSha256: "f".repeat(64) })).status, 422);
  const result = await post("/api/build", { ...selection, baseSha256 });
  assert.equal(result.status, 200);
  const [updated] = zipEntries(Buffer.from(await result.arrayBuffer()), { match: /.*/, maxBytes: 64 * 1024 });
  const updatedText = updated.data.toString("utf8");
  assert.match(updatedText, /Inspect the meshes/);
  assert.match(updatedText, /Export only the delivery collection/);
  assert.notEqual(sha256(updated.data), baseSha256);
  assert.equal(catalog[0].base.skillText, skillText);
});

test("a changed, missing or revoked operator catalog invalidates the portal plan", async t => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const workspace = await mkdtemp(join(tmpdir(), "catalog "));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const catalogPath = join(workspace, "catalog.json");
  await writeFile(catalogPath, "[]");
  const { post } = await portal(t, { catalogPath });
  const { handle, plan } = await (await post("/api/plan", fixture)).json();
  const [job] = plan.candidates;
  const selection = { handle, planHash: plan.planHash, candidateId: job.id };
  await writeFile(catalogPath, JSON.stringify([{ id: "glb", revision: "new", name: job.name, trigger: job.trigger,
    outcome: job.outcome, capabilities: job.requiredCapabilities, rules: job.requiredRules }]));
  assert.equal((await post("/api/build", selection)).status, 409);
  const next = await (await post("/api/plan", fixture)).json();
  assert.equal(next.plan.counts.Reuse, 1);
  await writeFile(catalogPath, "corrupt");
  assert.equal((await post("/api/plan", fixture)).status, 409);
  await rm(catalogPath);
  assert.equal((await post("/api/build", { handle: next.handle, planHash: next.plan.planHash,
    candidateId: next.plan.candidates[0].id })).status, 409);
  assert.equal((await post("/api/plan", fixture)).status, 409);
});

test("named SOP compiler preflight reports unusable prose before offering approval", async t => {
  const { post } = await portal(t);
  const broken = structuredClone(fixture);
  broken.sources[0].markdown = broken.sources[0].markdown.replace("Inspect the meshes", "Inspect both meshes: the model and logo");
  const { plan } = await (await post("/api/plan", broken)).json();
  const [candidate] = plan.candidates;
  assert.equal(candidate.disposition, "Create");
  assert.equal(candidate.buildable, false);
  assert.match(candidate.buildPreflight.reason, /plain-text line/);
});
