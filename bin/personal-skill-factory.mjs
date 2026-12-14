#!/usr/bin/env node
import { mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { bindManifest, checkManifest, checkProposal, checkScope, select } from "../lib/personal/contract.mjs";
import { reviewInTerminal } from "../lib/personal/review.mjs";
import { buildPersonalSkill, planWithBuildability } from "../lib/personal/build.mjs";
import { discoverPersonalRequest } from "../lib/personal/discover.mjs";
import { bindRelease, memberOutput, verifyInstallation } from "../lib/personal/install.mjs";
import { packagePersonalSkillSet } from "../lib/personal/package.mjs";
import { sha256 } from "../lib/skillfile.mjs";

const MAX_SOURCE_BYTES = 512 * 1024;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const SOURCE_EXTENSIONS = new Set([".md", ".markdown", ".txt"]);
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

async function readText(file, limit) {
  const info = await stat(file);
  if (!info.isFile() || info.size > limit) throw new Error("Expected a regular file within the size limit");
  const bytes = await readFile(file);
  if (bytes.length > limit) throw new Error("Input exceeded the size limit");
  return UTF8.decode(bytes);
}

async function readJson(file) {
  return JSON.parse((await readText(file, MAX_JSON_BYTES)).replace(/^\uFEFF/u, ""));
}

async function memberFile(root, path) {
  if (typeof path !== "string" || !path.trim() || isAbsolute(path)) {
    throw new Error("Use a file path relative to the manifest folder");
  }
  const file = await realpath(resolve(root, path));
  const within = relative(root, file);
  if (!within || isAbsolute(within) || within === ".." || within.startsWith(".." + sep)) {
    throw new Error("Manifest inputs must resolve inside its folder");
  }
  return file;
}

async function prepare(manifestPath, proposalPath) {
  const root = await realpath(dirname(resolve(manifestPath)));
  const manifest = await readJson(await memberFile(root, basename(manifestPath)));
  checkManifest(manifest, Boolean(proposalPath));
  if (manifest.sources.some(source => source.use === "sop-only") &&
      (mode === "prepare" || !process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY)) {
    throw new Error("For sop-only material the member must run review and build directly in a local terminal, without prepare");
  }
  const sources = [];
  const paths = new Set();
  let remaining = MAX_SOURCE_BYTES;
  for (const source of manifest.sources) {
    const file = await memberFile(root, source?.path);
    if (!SOURCE_EXTENSIONS.has(extname(file).toLowerCase()) || paths.has(file)) {
      throw new Error("Choose distinct Markdown or plain-text source files");
    }
    paths.add(file);
    const markdown = await readText(file, remaining);
    if (!markdown.trim()) throw new Error("A selected source is empty");
    remaining -= Buffer.byteLength(markdown);
    sources.push({ id: source.id, markdown, revision: sha256(markdown) });
  }
  const catalog = manifest.catalogPath === undefined ? [] : await readJson(await memberFile(root, manifest.catalogPath));
  function prepareReview(plan, evidence, build) {
    const prepared = bindManifest(manifest, bindRelease(plan, evidence, build));
    const updateBases = {};
    for (const item of plan.candidates) {
      const target = item.catalogTarget;
      if (item.disposition === "Update" && target?.baseSha256) {
        updateBases[item.id] = catalog.find(row => row.id.trim() === target.id).base.skillText;
      }
    }
    return { ...prepared, updateBases };
  }
  if (proposalPath) {
    const { preparePersonalProposal, buildPersonalProposal } = await import("../lib/personal/proposal.mjs");
    const snapshot = { request: manifest.request, sources, catalog };
    const proposal = await readJson(proposalPath);
    checkProposal(proposal, manifest.request);
    const { plan, evidence } = preparePersonalProposal(snapshot, proposal);
    return prepareReview(plan, evidence, (selection) => buildPersonalProposal(snapshot, proposal, selection));
  }
  const input = discoverPersonalRequest({ ...manifest.request, sources, catalog });
  checkScope(manifest.request, input.request.jobs);
  return prepareReview(planWithBuildability(input), [], (selection) => buildPersonalSkill(input, selection));
}

async function publish(destination, results, plan) {
  const dest = resolve(destination);
  const stage = await mkdtemp(join(dirname(dest), ".skill-factory-"));
  try {
    const bundled = results.length > 1 ? packagePersonalSkillSet(results) : undefined;
    await mkdir(join(stage, "skills"), { mode: 0o700 });
    for (const { archive, receipt } of results) {
      await writeFile(join(stage, "skills", receipt.name + ".zip"), archive, { flag: "wx", mode: 0o600 });
    }
    if (bundled) await writeFile(join(stage, "bundle.zip"), bundled, { mode: 0o600 });
    const receipt = { version: 1, status: "Preview", planHash: plan.planHash,
      ...(plan.factoryVersion && { factoryVersion: plan.factoryVersion }), skills: results.map((result) => result.receipt),
      ...(bundled && { bundleSha256: sha256(bundled) }) };
    await writeFile(join(stage, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n", { mode: 0o600 });
    await mkdir(dest, { mode: 0o700 });
    try {
      await rename(stage, join(dest, "result"));
    } catch (error) {
      await rmdir(dest);
      throw error;
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

const [mode, manifestPath, ...extra] = process.argv.slice(2);
if (mode === "--help" && manifestPath === undefined) {
  console.log("Usage: node bin/personal-skill-factory.mjs --verify\n"
    + "       node bin/personal-skill-factory.mjs prepare <manifest.json> [proposal.json]\n"
    + "       node bin/personal-skill-factory.mjs review <manifest.json> <new-selection.json> [proposal.json]\n"
    + "       node bin/personal-skill-factory.mjs build <manifest.json> <selection.json> <new-output-dir> [proposal.json]");
} else {
  try {
    const factoryVersion = verifyInstallation();
    if (mode === "--verify" && manifestPath === undefined) {
      console.log(JSON.stringify({ factoryVersion }));
    } else if (!manifestPath || (mode === "prepare" && extra.length > 1) ||
        (mode === "review" && (extra.length < 1 || extra.length > 2)) ||
        (mode === "build" && (extra.length < 2 || extra.length > 3)) || !["prepare", "review", "build"].includes(mode)) {
      throw new Error("Use --help for the prepare, review and build commands");
    } else if (mode === "prepare") {
      const { plan, evidence } = await prepare(manifestPath, extra[0]);
      process.stdout.write(JSON.stringify({ plan, evidence }, null, 2) + "\n");
    } else if (mode === "review") {
      const selectionFile = memberOutput(extra[0], factoryVersion);
      await reviewInTerminal(await prepare(manifestPath, extra[1]), selectionFile);
    } else {
      const [selectionPath, output, proposalPath] = extra;
      const destination = memberOutput(output, factoryVersion);
      const prepared = await prepare(manifestPath, proposalPath);
      const selections = select(await readJson(selectionPath), prepared.plan, prepared.evidence);
      const results = [];
      for (const { reviewedStepIds, ...selection } of selections) {
        const built = await prepared.build(selection);
        if (reviewedStepIds) built.receipt.reviewedStepIds = reviewedStepIds;
        results.push(built);
      }
      await publish(destination, results, prepared.plan);
      console.log("Preview files and receipt saved in the output directory's result folder.");
    }
  } catch (error) {
    console.error("Skill Factory:", error.message);
    process.exitCode = 1;
  }
}
