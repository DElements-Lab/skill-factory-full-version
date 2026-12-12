#!/usr/bin/env node
import { mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { buildPersonalSkill } from "../lib/personal/build.mjs";
import { discoverPersonalRequest } from "../lib/personal/discover.mjs";
import { packagePersonalSkillSet } from "../lib/personal/package.mjs";
import { planFromEnvelope } from "../lib/personal/request.mjs";
import { sha256 } from "../lib/skillfile.mjs";

const RELEASE = new URL("../factory-version.json", import.meta.url);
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

async function bindRelease(plan, evidence, build) {
  let release;
  try {
    release = JSON.parse(await readFile(RELEASE, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { plan, evidence, build };
  }
  if (!/^[a-f0-9]{64}$/.test(release.digest) || release.digest !== sha256(JSON.stringify(release.files))) {
    throw new Error("The Factory package version record is invalid");
  }
  const planHash = sha256(JSON.stringify([plan.planHash, release.digest]));
  return {
    plan: { ...plan, planHash, factoryVersion: release.digest },
    evidence,
    build: (selection) => build({ ...selection, planHash: plan.planHash }),
  };
}

async function prepare(manifestPath, proposalPath) {
  const root = await realpath(dirname(resolve(manifestPath)));
  const manifest = await readJson(await memberFile(root, basename(manifestPath)));
  if (!manifest?.request || !Array.isArray(manifest.sources) || manifest.sources.length > 8) {
    throw new Error("Provide a request and at most eight selected sources");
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
    remaining -= Buffer.byteLength(markdown);
    sources.push({ id: source.id, markdown, revision: sha256(markdown) });
  }
  const catalog = manifest.catalogPath === undefined ? [] : await readJson(await memberFile(root, manifest.catalogPath));
  if (proposalPath) {
    const { preparePersonalProposal, buildPersonalProposal } = await import("../lib/personal/proposal.mjs");
    const snapshot = { request: manifest.request, sources, catalog };
    const proposal = await readJson(proposalPath);
    const { plan, evidence } = preparePersonalProposal(snapshot, proposal);
    return bindRelease(plan, evidence, (selection) => buildPersonalProposal(snapshot, proposal, selection));
  }
  const input = discoverPersonalRequest({ ...manifest.request, sources, catalog });
  return bindRelease(planFromEnvelope(input), [], (selection) => buildPersonalSkill(input, selection));
}

function select(value, plan) {
  if (value?.planHash !== plan.planHash) throw new Error("Stale or mismatched plan. Prepare and review it again");
  const many = Object.hasOwn(value, "selections");
  const allowed = many ? ["planHash", "selections"] : ["planHash", "candidateId", "baseSha256"];
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw new Error("Unexpected selection field");
  const rows = many ? value.selections : [{ candidateId: value.candidateId, baseSha256: value.baseSha256 }];
  if (!Array.isArray(rows) || !rows.length || rows.length > plan.candidates.length) {
    throw new Error("Select at least one distinct candidate from this plan");
  }

  const seen = new Set();
  return rows.map((row) => {
    if (!row || !Object.hasOwn(row, "candidateId") || Object.keys(row).some((key) => !["candidateId", "baseSha256"].includes(key))
        || seen.has(row.candidateId)) throw new Error("Expected distinct approved candidates");
    seen.add(row.candidateId);
    return { ...row, planHash: plan.planHash };
  });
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
  console.log("Usage: node bin/personal-skill-factory.mjs prepare <manifest.json> [proposal.json]\n"
    + "       node bin/personal-skill-factory.mjs build <manifest.json> <selection.json> <new-output-dir> [proposal.json]");
} else {
  try {
    if (!manifestPath || (mode === "prepare" && extra.length > 1) ||
        (mode === "build" && (extra.length < 2 || extra.length > 3)) || !["prepare", "build"].includes(mode)) {
      throw new Error("Use --help for the prepare and build commands");
    }
    if (mode === "prepare") {
      const { plan, evidence } = await prepare(manifestPath, extra[0]);
      process.stdout.write(JSON.stringify({ plan, evidence }, null, 2) + "\n");
    } else {
      const [selectionPath, destination, proposalPath] = extra;
      const prepared = await prepare(manifestPath, proposalPath);
      const selections = select(await readJson(selectionPath), prepared.plan);
      const results = [];
      for (const selection of selections) results.push(await prepared.build(selection));
      await publish(destination, results, prepared.plan);
      console.log("Preview files and receipt saved in the output directory's result folder.");
    }
  } catch (error) {
    console.error("Skill Factory:", error.message);
    process.exitCode = 1;
  }
}
