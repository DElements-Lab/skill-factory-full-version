import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sha256 } from "../lib/skillfile.mjs";
import { zipEntries } from "../lib/zip.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));

async function startPortal(t, entry) {
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, PORT: "0", SKILL_FACTORY_CATALOG: "" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const closed = once(child, "close", { signal: AbortSignal.timeout(5000) });
    child.kill("SIGKILL");
    await closed;
  };
  t.after(stop);
  const lines = createInterface({ input: child.stdout });
  try {
    const [line] = await Promise.race([
      once(lines, "line", { signal: AbortSignal.timeout(10000) }),
      once(child, "close").then(([code, signal]) => { throw new Error(`Portal exited during startup (${signal ?? code})`); }),
    ]);
    const match = /^Skill Factory: (http:\/\/127\.0\.0\.1:[1-9]\d*)$/.exec(line);
    assert.ok(match, `Expected the loopback URL, got ${line}`);
    return { origin: match[1], stop };
  } finally {
    lines.close();
  }
}

function post(origin, path, data) {
  return fetch(origin + path, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(data), signal: AbortSignal.timeout(10000),
  });
}

async function analyze(origin, example) {
  const response = await post(origin, "/api/plan", example);
  assert.equal(response.status, 200);
  const { handle, plan } = await response.json();
  assert.deepEqual(plan.candidates.map(row => [row.name, row.disposition]), [["blender-glb-export", "Create"]]);
  return { handle, planHash: plan.planHash, candidateId: plan.candidates[0].id };
}

test("the server CLI starts, forgets plans on restart, and rebuilds the scoped Blender download", { timeout: 60000 }, async (t) => {
  let checkout = repo;
  if (process.platform !== "win32") {
    const temp = await mkdtemp(join(tmpdir(), "skill-factory-startup-"));
    t.after(() => rm(temp, { recursive: true, force: true }));
    checkout = join(temp, "Factory checkout");
    await symlink(repo, checkout, "dir");
  }
  const entry = join(checkout, "apps", "factory-web", "server.mjs");
  const first = await startPortal(t, entry);
  const page = await fetch(first.origin, { signal: AbortSignal.timeout(10000) });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<h1>Skill Factory<\/h1>/);
  const sample = await fetch(first.origin + "/example.json", { signal: AbortSignal.timeout(10000) });
  assert.equal(sample.status, 200);
  const example = await sample.json();
  const file = new URL("../apps/factory-web/example.json", import.meta.url);
  assert.deepEqual(example, JSON.parse(await readFile(file, "utf8")));
  assert.match(example.sources[0].markdown, /## KYC review/);
  const previous = await analyze(first.origin, example);
  await first.stop();

  const second = await startPortal(t, entry);
  const expired = await post(second.origin, "/api/build", previous);
  assert.equal(expired.status, 404);
  const selection = await analyze(second.origin, example);
  const download = await post(second.origin, "/api/build", selection);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("x-skill-status"), "Preview");
  const zip = Buffer.from(await download.arrayBuffer());
  assert.equal(sha256(zip), download.headers.get("x-archive-sha256"));
  const entries = zipEntries(zip, { match: /.*/, maxBytes: 64 * 1024 });
  assert.deepEqual(entries.map(entry => entry.name), ["blender-glb-export/SKILL.md"]);
  const skill = entries[0].data;
  assert.equal(sha256(skill), download.headers.get("x-skill-sha256"));
  assert.match(skill.toString("utf8"), /catalog\.glb/);
  assert.doesNotMatch(skill.toString("utf8"), /KYC|identity document|customer onboarding/i);
});
