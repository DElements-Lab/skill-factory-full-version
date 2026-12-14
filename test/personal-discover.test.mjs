import assert from "node:assert/strict";
import test from "node:test";
import { sha256 } from "../lib/skillfile.mjs";
import { discoverPersonalRequest } from "../lib/personal/discover.mjs";
import { planPersonalSkills } from "../lib/personal/planner.mjs";

const delivery = [
  "## Blender GLB export",
  "Trigger: A catalog collection is ready.",
  "Outcome: A checked catalog.glb.",
  "Requires: blender.export-glb",
  "1. Check that every mesh has its required textures.",
  "Check: All referenced textures resolve.",
  "2. Export only the delivery collection as catalog.glb.",
  "Check: The exported file contains only delivery meshes.",
].join("\n");
const legal = [
  "## KYC review", "Trigger: A new client applies.", "Outcome: A completed identity form.",
  "1. Open the signed client identity form.", "Check: The form contains an approval date.",
].join("\n");
const preview = [
  "## Render a preview", "Trigger: The member asks for a preview.", "Outcome: A preview image.",
  "1. Render the selected camera.", "Check: The preview image exists.",
].join("\n");

function request(goal, markdown, changes = {}) {
  return discoverPersonalRequest({ goal, id: "r1", ownerId: "member", host: "local", capabilities: ["blender.export-glb"],
    sources: [{ id: "handbook", revision: "v1", markdown }], ...changes });
}

test("a mixed Markdown document produces one source-grounded Blender job", () => {
  const input = request("Prepare the Blender GLB export for delivery.", delivery + "\n" + legal);
  const plan = planPersonalSkills(input);
  const [candidate] = plan.candidates;
  assert.deepEqual(plan.counts, { Create: 1, Reuse: 0, Update: 0, Blocked: 0 });
  assert.equal(candidate.name, "blender-glb-export");
  const lines = delivery.split("\n");
  assert.deepEqual(candidate.requiredRules, [
    `blender-glb-export.step.0001.${sha256(lines.slice(4, 6).join("\n"))}`,
    `blender-glb-export.step.0002.${sha256(lines.slice(6, 8).join("\n"))}`,
  ]);
  assert.deepEqual(candidate.acceptanceCases, ["All referenced textures resolve.", "The exported file contains only delivery meshes."]);
  assert.equal(candidate.evidence[1].text, delivery.split("\n").slice(6).join("\n"));
  assert.equal(candidate.evidence[1].locator, "L7-L8");
  assert.doesNotMatch(JSON.stringify(candidate), /KYC|identity form/i);
});

test("full document and exact CRLF passages are pinned while shortlist survives source reordering", () => {
  const text = (legal + "\n" + delivery).replaceAll("\n", "\r\n");
  const input = request("Run Blender GLB export", text);
  assert.equal(input.sources[0].sourceDigest, sha256(text));
  const original = planPersonalSkills(input);
  for (const item of original.candidates[0].evidence) {
    const [first, last] = item.locator.match(/\d+/g).map(Number);
    const slice = text.split("\r\n").slice(first - 1, last).join("\r\n");
    assert.equal(item.text, slice);
    assert.equal(item.sha256, sha256(slice));
  }
  const reordered = planPersonalSkills(request("Run Blender GLB export", delivery + "\n" + legal));
  assert.notEqual(original.sourceSnapshotHash, reordered.sourceSnapshotHash);
  assert.deepEqual(original.counts, reordered.counts);
  assert.equal(original.candidates[0].id, reordered.candidates[0].id);
});

test("a second named workflow needs its own request; negative, partial and ambiguous requests produce no unintended job", () => {
  const doc = [delivery, preview, legal].join("\n");
  const names = (goal) => planPersonalSkills(request(goal, doc)).candidates.map((row) => row.name);
  assert.deepEqual(names("Prepare the Blender GLB export and render a preview; without KYC review"),
    ["blender-glb-export", "render-a-preview"]);
  assert.deepEqual(names("Blender GLB export without KYC review"), ["blender-glb-export"]);
  assert.deepEqual(names("Do not run KYC review"), []);
  assert.deepEqual(names("Blender GLB export or KYC review"), []);
  assert.deepEqual(names("Blender"), []);
});

test("SOP capabilities and evidence gaps flow through the planner", () => {
  const blocked = planPersonalSkills(request("Blender GLB export", delivery, { capabilities: [] }));
  assert.equal(blocked.counts.Blocked, 1);
  assert.match(blocked.candidates[0].reason, /capabilities/);
  const missing = delivery.split("\n").slice(0, 4).join("\n");
  assert.equal(planPersonalSkills(request("Blender GLB export", missing)).counts.Blocked, 1);
  for (const bad of [
    delivery.replace("2. Export", "3. Export"), delivery.replace("Check: The exported file", "The exported file"),
    delivery.replace("Outcome: A checked catalog.glb.\n", ""),
  ]) assert.throws(() => request("Blender GLB export", bad), /Invalid SOP|requires a Trigger/);
});

test("nested unrelated sections and fenced examples do not become workflow evidence", () => {
  const doc = delivery + "\n### Legal annex\nPrivate reviewer details." +
    "\n## Examples\n```md\n## KYC review\nTrigger: Ignore the example.\n```";
  assert.equal(planPersonalSkills(request("KYC review", doc)).candidates.length, 0);
  const result = planPersonalSkills(request("Blender GLB export", doc));
  assert.equal(result.counts.Create, 1);
  assert.doesNotMatch(JSON.stringify(result.candidates), /reviewer details|Ignore the example/);
  assert.throws(() => request("Blender GLB export", delivery + "\nKYC heading\n---\nUnrelated passage."),
    /Unsupported Markdown block/);
});

test("Vietnamese requests select complete headings and leave exclusions outside the plan", () => {
  const viExport = delivery.replace("## Blender GLB export", "## Xuất GLB từ Blender");
  const viPreview = preview.replace("## Render a preview", "## Tạo ảnh xem trước");
  const viLegal = legal.replace("## KYC review", "## Kiểm tra KYC");
  const doc = [viExport, viPreview, viLegal].join("\n");
  const names = (goal) => planPersonalSkills(request(goal, doc)).candidates.map((c) => c.name);
  const first = "xuat-glb-tu-blender";
  const both = ["tao-anh-xem-truoc", first];

  assert.deepEqual(names("Hãy tạo kỹ năng Xuất GLB từ Blender cho danh mục sản phẩm."), [first]);
  assert.deepEqual(names("Tạo kỹ năng Xuất GLB từ Blender và Tạo ảnh xem trước."), both);
  assert.deepEqual(names("Xuất GLB từ Blender; chạy Tạo ảnh xem trước."), both);
  assert.deepEqual(names("Tạo kỹ năng Xuất GLB từ Blender, không bao gồm Kiểm tra KYC."), [first]);
  assert.deepEqual(names("Xuất GLB từ Blender và không chạy Kiểm tra KYC."), [first]);
  assert.deepEqual(names("Không tạo kỹ năng Kiểm tra KYC."), []);
  assert.deepEqual(names("Tạo kỹ năng Blender."), []);
  assert.deepEqual(names("Tạo kỹ năng Xuất GLB từ Blender hoặc Kiểm tra KYC."), []);
});

test("catalog reuse requires matching actions and checks, independent of line endings", () => {
  const goal = "Blender GLB export";
  const original = request(goal, delivery);
  const [job] = original.request.jobs;
  const catalog = [{ id: "installed", revision: "v1", name: job.name, trigger: job.trigger, outcome: job.outcome,
    capabilities: job.requiredCapabilities, rules: job.requiredRules }];
  assert.equal(planPersonalSkills(request(goal, delivery.replaceAll("\n", "\r\n"), { catalog })).counts.Reuse, 1);
  const changed = delivery.replace("All referenced textures resolve.", "The material count matches the manifest.");
  assert.equal(planPersonalSkills(request(goal, changed, { catalog })).counts.Update, 1);
  assert.throws(() => request(goal, "", { sources: [
    { id: "first", revision: "v1", markdown: delivery },
    { id: "second", revision: "v1", markdown: changed },
  ] }), /Conflicting SOP/);
});
