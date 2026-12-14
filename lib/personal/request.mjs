import { normalizeMarkdownSources } from "./markdown.mjs";
import { planPersonalSkills } from "./planner.mjs";

/** A local caller or authenticated service supplies the selected owner's envelope. */
export function planFromEnvelope(input) {
  const allowed = input?.request?.allowedSourceIds;
  if (!Array.isArray(allowed) || !Array.isArray(input.sources)) {
    throw new Error("Expected request.allowedSourceIds and sources arrays");
  }
  const allowedIds = new Set(allowed.map((id) => typeof id === "string" ? id.trim() : id));
  const admitted = input.sources.filter((source) => allowedIds.has(source?.id));
  return planPersonalSkills({ ...input, sources: normalizeMarkdownSources(admitted) });
}
