#!/usr/bin/env node
// Read a local, owner-scoped request envelope and write its plan to stdout.
import { readFileSync } from "node:fs";
import { planFromEnvelope } from "../lib/personal/request.mjs";

const args = process.argv.slice(2);
if (args.length !== 1 || args[0].startsWith("-")) {
  console.error("Usage: node bin/plan-personal-skills.mjs <request.json>");
  process.exitCode = 2;
} else {
  try {
    const input = JSON.parse(readFileSync(args[0], "utf8"));
    const plan = planFromEnvelope(input);
    process.stdout.write(JSON.stringify(plan, null, 2) + "\n");
  } catch (error) {
    const reason = error instanceof SyntaxError ? "invalid JSON input" : error.message;
    console.error("Cannot plan personal skills:", reason);
    process.exitCode = 1;
  }
}
