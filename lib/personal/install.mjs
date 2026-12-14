// Both packaging and verification enumerate the same closed set. Never open a
// path supplied by an installed manifest. Check the release ZIP checksum before
// installing: an in-package digest detects drift, it cannot authenticate code.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256 } from "../skillfile.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const record = "factory-version.json";
export const payload = Object.freeze([
  "SKILL.md", "bin/personal-skill-factory.mjs",
  "config/personal/request.schema.json", "config/personal/plan.schema.json",
  "config/personal/manifest.schema.json", "config/personal/proposal.schema.json",
  "config/personal/selection.schema.json", "config/personal/receipt.schema.json",
  "config/personal/rejected-repos.txt", "config/personal/rules.tsv",
  "apps/factory-web/example.json", "apps/factory-web/server.mjs", "apps/factory-web/public/app.js",
  "apps/factory-web/public/index.html", "apps/factory-web/public/style.css",
  "lib/checks.mjs", "lib/skillfile.mjs", "lib/zip.mjs",
  "lib/personal/build.mjs", "lib/personal/discover.mjs", "lib/personal/markdown.mjs",
  "lib/personal/package.mjs", "lib/personal/planner.mjs", "lib/personal/proposal.mjs",
  "lib/personal/render-skill.mjs", "lib/personal/request.mjs", "lib/personal/validate-skill.mjs",
  "lib/personal/install.mjs", "lib/personal/contract.mjs", "lib/personal/review.mjs",
  "tools/verify-operations.mjs", "docs/operations.md",
]);

export function versionRecord(files) {
  const digest = sha256(JSON.stringify(files));
  return { digest, bytes: Buffer.from(JSON.stringify({ version: 1, digest, files }, null, 2) + "\n") };
}

function checkLayout() {
  const allowed = new Set([...payload, record]);
  const dirs = new Set(["."]);
  for (const path of payload) {
    for (let dir = posix.dirname(path); dir !== "."; dir = posix.dirname(dir)) {
      dirs.add(dir);
      allowed.add(dir);
    }
  }
  for (const dir of [...dirs].sort()) {
    const path = join(root, dir);
    if (!lstatSync(path).isDirectory()) throw new Error("invalid directory");
    for (const name of readdirSync(path)) {
      if (allowed.has(posix.join(dir, name)) || [".DS_Store", "Thumbs.db", "desktop.ini"].includes(name)) continue;
      throw new Error("unexpected entry");
    }
  }
}

function readPayload(path) {
  const file = join(root, path);
  const info = lstatSync(file);
  if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new Error("invalid file");
  return readFileSync(file);
}

export function verifyInstallation() {
  // Keep repository and unpacked source archive use possible. Removing version
  // metadata from an install must never silently switch it to development mode.
  if (!existsSync(join(root, record)) && !existsSync(join(root, "SKILL.md"))
      && existsSync(join(root, "tools/package-personal-factory.mjs"))
      && existsSync(join(root, "distribution/personal-skill-factory/SKILL.md"))) return null;
  try {
    checkLayout();
    const hashes = Object.fromEntries(payload.map((path) => [path, sha256(readPayload(path))]));
    const { digest, bytes } = versionRecord(hashes);
    if (!bytes.equals(readPayload(record))) throw new Error("version mismatch");
    return digest;
  } catch {
    throw new Error("Factory installation is incomplete or changed. Extract a verified ZIP into a new folder.");
  }
}

// Both CLI outputs claim a new name in an existing parent. Use that same
// resolved parent when writing, even if a linked directory changes during review.
export function memberOutput(path, factoryVersion) {
  if (factoryVersion === null) return path;
  const target = resolve(path);
  const parent = realpathSync.native(dirname(target));
  const fromInstall = relative(realpathSync.native(root), parent);
  if (!isAbsolute(fromInstall) && fromInstall !== ".." && !fromInstall.startsWith(".." + sep)) {
    throw new Error("Save member files outside the Factory installation.");
  }
  return join(parent, basename(target));
}

export function bindRelease(plan, evidence, build, factoryVersion = verifyInstallation()) {
  if (factoryVersion === null) return { plan, evidence, build };
  const planHash = sha256(JSON.stringify([plan.planHash, factoryVersion]));
  return {
    plan: { ...plan, planHash, factoryVersion },
    evidence,
    async build(selection) {
      if (selection.planHash !== planHash) throw new Error("Stale or mismatched plan. Prepare and review it again");
      const result = await build({ ...selection, planHash: plan.planHash });
      return { ...result, receipt: { ...result.receipt, planHash } };
    },
  };
}
