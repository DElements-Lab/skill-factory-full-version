// This records an operator's choices. A local selection is not an identity credential.
import { createInterface } from "node:readline/promises";
import { writeFile } from "node:fs/promises";

const show = value => JSON.stringify(value).replace(/[\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
  c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

export async function collectReview({ plan, evidence, updateBases }, ask, print) {
  print("Mục tiêu " + show(plan.goal) + " · " + show(plan.host) + " · " + plan.planHash);
  print("Số đề xuất " + plan.candidates.length + " · " + show(plan.counts));
  const selections = [];
  for (const item of plan.candidates) {
    print("\n" + item.name + " · " + item.disposition + " · " + show(item.reason));
    print("Khi " + show(item.trigger) + " → " + show(item.outcome));
    print("Công cụ cần có " + show(item.requiredCapabilities));
    if (item.catalogTarget) print("Đối chiếu " + show(item.catalogTarget));
    if (!["Create", "Update"].includes(item.disposition) || item.buildable === false) {
      if (item.buildPreflight?.reason) print(show(item.buildPreflight.reason));
      continue;
    }
    const row = { candidateId: item.id };
    if (item.disposition === "Update") {
      if (!updateBases?.[item.id]) { print("Thiếu bản gốc để duyệt."); continue; }
      print("Giữ nguyên bản gốc " + show(updateBases[item.id]));
      row.baseSha256 = item.catalogTarget.baseSha256;
    }
    if (evidence.kind === "ai-derived-sop") {
      const steps = evidence.steps.filter(step => step.name === item.name);
      row.reviewedStepIds = [];
      for (const step of steps) {
        print("AI · " + step.number + ". " + show(step.action) + " → " + show(step.check));
        for (const span of step.spans) {
          print("Nguồn " + show(span.sourceId) + " L" + span.firstLine + "-L" + span.lastLine + " " + show(span.quote));
        }
        if (!await ask("Nguồn có đúng phạm vi và đủ căn cứ cho cả bước lẫn điều kiện kiểm tra?")) break;
        row.reviewedStepIds.push(step.sectionId);
      }
      if (!steps.length || row.reviewedStepIds.length !== steps.length) { print("Đã loại " + item.name); continue; }
    } else {
      for (const passage of item.evidence) print(show([passage.sourceId, passage.locator, passage.text]));
    }
    if (await ask("Duyệt " + item.name + (row.baseSha256 ? " và phần bổ sung vào đúng bản gốc trên" : "") + "?")) {
      selections.push(row);
    }
  }
  if (!selections.length) throw new Error("No candidate approved. No selection written");
  return { version: 1, planHash: plan.planHash, selections };
}

export async function reviewInTerminal(prepared, destination) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Review requires an interactive terminal");
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const ask = async question => (await terminal.question(question + " [y/N] ")).trim().toLowerCase() === "y";
    const choice = await collectReview(prepared, ask, console.log);
    await writeFile(destination, JSON.stringify(choice, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    console.log("Đã lưu lựa chọn cho " + choice.selections.length + " skill.");
  } finally { terminal.close(); }
}
