#!/usr/bin/env node
import { mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { buildPersonalSkill } from "../lib/personal/build.mjs";

async function publishLocalResult(destination, { archive, receipt }) {
  const target = resolve(destination);
  const stage = await mkdtemp(join(dirname(target), ".personal-skill-"));
  try {
    await writeFile(join(stage, `${receipt.name}.zip`), archive, { mode: 0o600, flag: "wx" });
    await writeFile(join(stage, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    // Claim an unused name exclusively, then publish the finished directory in one rename.
    await mkdir(target, { mode: 0o700 });
    try {
      await rename(stage, join(target, "result"));
    } catch (error) {
      await rmdir(target);
      throw error;
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
if (args.length !== 3 || args.some((value) => !value || value.startsWith("-"))) {
  console.error("Usage: node bin/build-personal-skill.mjs <request.json> <selection.json> <new-output-dir>");
  process.exitCode = 2;
} else {
  try {
    const [request, selection] = await Promise.all(args.slice(0, 2).map(async (file) => JSON.parse(await readFile(file, "utf8"))));
    await publishLocalResult(args[2], await buildPersonalSkill(request, selection));
    console.log("Preview package and receipt saved in the output directory's result folder.");
  } catch (error) {
    console.error("Cannot build personal skill:", error instanceof SyntaxError ? "invalid JSON input" : error.message);
    process.exitCode = 1;
  }
}
