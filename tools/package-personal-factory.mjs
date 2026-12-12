#!/usr/bin/env node
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { storedArchive } from "../lib/personal/package.mjs";
import { sha256 } from "../lib/skillfile.mjs";
import { zipEntries } from "../lib/zip.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FOLDER = "personal-skill-factory";
const OUTPUT = FOLDER + ".zip";
const FILES = [
  ["SKILL.md", "distribution/personal-skill-factory/SKILL.md"],
  "bin/personal-skill-factory.mjs", "bin/build-personal-skill.mjs", "bin/plan-personal-skills.mjs",
  "config/personal/request.schema.json", "config/personal/plan.schema.json",
  "config/personal/rejected-repos.txt", "config/personal/rules.tsv",
  "apps/factory-web/example.json", "apps/factory-web/server.mjs", "apps/factory-web/public/app.js",
  "apps/factory-web/public/index.html", "apps/factory-web/public/style.css",
  "lib/checks.mjs", "lib/skillfile.mjs", "lib/zip.mjs",
  "lib/personal/build.mjs", "lib/personal/discover.mjs", "lib/personal/markdown.mjs",
  "lib/personal/package.mjs", "lib/personal/planner.mjs", "lib/personal/proposal.mjs",
  "lib/personal/render-skill.mjs", "lib/personal/request.mjs", "lib/personal/validate-skill.mjs",
];

async function bundle(destination) {
  const entries = await Promise.all(FILES.map(async (file) => {
    const [target, source] = Array.isArray(file) ? file : [file, file];
    return { name: FOLDER + "/" + target, data: await readFile(join(ROOT, source)) };
  }));
  const files = Object.fromEntries(entries.map(({ name, data }) => [name.slice(FOLDER.length + 1), sha256(data)]));
  const release = { version: 1, digest: sha256(JSON.stringify(files)), files };
  entries.push({ name: FOLDER + "/factory-version.json", data: Buffer.from(JSON.stringify(release, null, 2) + "\n") });
  const zip = storedArchive(entries);
  const checked = zipEntries(zip, { match: /.*/, maxBytes: zip.length });
  if (checked.length !== entries.length ||
      checked.some(({ name, data }, i) => entries[i].name !== name || !entries[i].data.equals(data))) {
    throw new Error("Install archive failed the content check");
  }

  const dir = resolve(destination);
  await mkdir(dir, { mode: 0o700 });
  try {
    await writeFile(join(dir, OUTPUT), zip, { mode: 0o600 });
    await writeFile(join(dir, "SHA256SUMS"), sha256(zip) + "  " + OUTPUT + "\n", { mode: 0o600 });
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  console.log(OUTPUT + " built and checked");
}

try {
  const [destination, ...extra] = process.argv.slice(2);
  if (!destination || extra.length || destination.startsWith("-")) {
    throw new Error("Usage: node tools/package-personal-factory.mjs <new-output-dir>");
  }
  await bundle(destination);
} catch (error) {
  console.error("Skill Factory package:", error.message);
  process.exitCode = 1;
}
