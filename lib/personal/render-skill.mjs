// The personal build limits and renderer are pinned to the shared Factory baseline.
export const LIMITS = {
  when_to_use: [10, 200],
  do: [10, 300],
  check: [5, 200],
  expected_result: [10, 300],
};

export const MAX_STEPS = 12;

/** SKILL.md of a checked skill card. Each value is one checked line starting with a letter or digit. */
export function renderSkill(skill) {
  const title = skill.name.replace(/-/g, " ");
  return [
    "---", `name: ${skill.name}`, `description: ${skill.description}`, "---", "",
    `# ${title[0].toUpperCase()}${title.slice(1)}`, "", skill.description, "",
    "## When to use", ...skill.when_to_use.map((w) => `- ${w}`), "",
    "## Steps", ...skill.steps.flatMap((s, i) => [`${i + 1}. ${s.do}`, `   Check: ${s.check}`]), "",
    "## Expected result", skill.expected_result, "",
    "## Limits", ...(skill.limits.length ? skill.limits.map((l) => `- ${l}`) : ["- None given."]), "",
  ].join("\n");
}
