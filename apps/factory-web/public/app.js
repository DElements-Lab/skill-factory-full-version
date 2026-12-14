const el = (id) => document.getElementById(id);
const form = el("request");
const sources = el("sources");
const results = el("results");
const sample = el("sample");
const analyze = el("analyze");
const addFiles = el("add-files");
const picker = el("file-picker");
const LIMIT = 512 * 1024;
const MAX_SOURCES = 8;
let sourceNumber = 0;
let current = null;
let operation = null;
let receiptUrl;

function node(tag, text, className) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}

function status(id, message = "", error = false) {
  if (id === "build-status" && receiptUrl) {
    URL.revokeObjectURL(receiptUrl);
    receiptUrl = undefined;
  }
  const area = el(id);
  area.textContent = message;
  area.classList.toggle("error", error);
}

function empty(title, message) {
  const box = node("div", undefined, "empty");
  box.append(node("strong", title), node("p", message));
  results.append(box);
}

function syncButtons() {
  sample.disabled = analyze.disabled = Boolean(operation);
  addFiles.disabled = Boolean(operation) || sources.children.length >= MAX_SOURCES;
  for (const button of results.querySelectorAll("button")) {
    const approval = button.closest(".candidate")?.querySelector(".base-approval input");
    button.disabled = Boolean(operation) || Boolean(approval && !approval.checked);
    if (approval) approval.disabled = Boolean(operation);
  }
}

function invalidate() {
  operation?.abort();
  operation = null;
  current = null;
  results.replaceChildren();
  empty("Chưa có đề xuất", "Chọn quy trình và phân tích tài liệu để xem kỹ năng phù hợp.");
  status("request-status");
  status("build-status");
  syncButtons();
}

function begin() {
  const controller = new AbortController();
  operation = controller;
  syncButtons();
  return controller;
}

function finish(controller) {
  if (operation === controller) {
    operation = null;
    syncButtons();
  }
}

function addSource(name, markdown) {
  const id = "source-" + (++sourceNumber);
  const item = node("div", undefined, "source");
  const bar = node("div", undefined, "source-title");
  const label = node("label", "Tên tài liệu");
  label.htmlFor = id + "-name";
  const remove = node("button", "Xóa", "remove small");
  remove.type = "button";
  remove.setAttribute("aria-label", "Xóa tài liệu " + name);
  const input = node("input");
  input.id = label.htmlFor;
  input.dataset.field = "name";
  input.maxLength = 180;
  input.required = true;
  input.value = name;
  input.addEventListener("change", () => remove.setAttribute("aria-label", "Xóa tài liệu " + input.value));
  const bodyLabel = node("label", "Nội dung Markdown");
  bodyLabel.htmlFor = id + "-body";
  const area = node("textarea");
  area.id = bodyLabel.htmlFor;
  area.dataset.field = "markdown";
  area.rows = 7;
  area.required = true;
  area.spellcheck = false;
  area.placeholder = "## Tên quy trình";
  area.value = markdown;
  remove.addEventListener("click", () => {
    item.remove();
    if (!sources.children.length) addSource("nguon.md", "");
    invalidate();
    sources.querySelector("input").focus();
  });
  bar.append(label, remove);
  item.append(bar, input, bodyLabel, area);
  sources.append(item);
}

function readSources() {
  return [...sources.children].map((item) => ({
    name: item.querySelector("input").value.trim(),
    markdown: item.querySelector("textarea").value,
  }));
}

function readRequest() {
  const files = readSources();
  if (new Set(files.map((s) => s.name)).size !== files.length) throw new Error("Hai tài liệu trùng tên.");
  const request = {
    goal: el("goal").value.trim(), host: el("host").value.trim(),
    capabilities: el("caps").value.split(",").map((s) => s.trim()).filter(Boolean), sources: files,
  };
  const body = JSON.stringify(request);
  if (new Blob([body]).size > LIMIT) throw new Error("Tổng yêu cầu vượt quá 512 KiB.");
  return body;
}

async function checkResponse(response) {
  if (response.ok) return;
  const detail = await response.json().catch(() => ({}));
  throw new Error(detail.error || "Yêu cầu chưa hoàn tất. Hãy thử lại.");
}

const labels = { Create: "Tạo mới", Reuse: "Dùng lại", Update: "Cập nhật", Blocked: "Bị chặn" };
const reasons = new Map([
  ["No catalog skill matches this trigger and outcome.", "Chưa có kỹ năng nào trong danh mục khớp điều kiện và kết quả này."],
  ["The catalog skill covers the requested job, rules and capabilities.", "Kỹ năng hiện có đã bao phủ quy trình và khả năng cần dùng."],
  ["The matching catalog skill needs changes for the requested rules or capabilities.", "Kỹ năng hiện có cần cập nhật cho quy trình này."],
]);
function reasonText(reason) {
  if (reasons.has(reason)) return reasons.get(reason);
  return reason.replace(/Host lacks required capabilities: ([^.]+(?:\.[^. ]+)*?)\.(?= |$)/g, "Trợ lý thiếu khả năng: $1.")
    .replace("The job has no source-backed rule.", "Tài liệu chưa có bước được dẫn nguồn.")
    .replace("The job has no acceptance case.", "Tài liệu chưa có điều kiện kiểm tra.");
}

function showPlan() {
  const { plan } = current;
  results.replaceChildren();
  const counts = node("p", undefined, "counts");
  for (const [code, label] of Object.entries(labels)) {
    const count = node("span");
    count.append(node("strong", String(plan.counts[code] ?? 0)), " " + label.toLowerCase());
    counts.append(count);
  }
  results.append(counts);
  if (!plan.candidates.length) {
    empty("Không tìm thấy quy trình phù hợp", "Kiểm tra tên quy trình trong yêu cầu có khớp tiêu đề ## của tài liệu.");
    return;
  }
  for (const candidate of plan.candidates) {
    const card = node("article", undefined, "candidate");
    const head = node("div", undefined, "candidate-title");
    head.append(node("h3", candidate.name), node("span", labels[candidate.disposition] || candidate.disposition,
      candidate.disposition === "Blocked" ? "decision blocked" : "decision"));
    const terms = node("dl");
    for (const [label, text] of [["Điều kiện kích hoạt", candidate.trigger], ["Kết quả", candidate.outcome]]) {
      terms.append(node("dt", label), node("dd", text));
    }
    const steps = node("details", undefined, "steps");
    steps.open = true;
    steps.append(node("summary", "Các bước và nguồn đối chiếu"));
    for (const passage of candidate.evidence) {
      const block = node("div", undefined, "passage");
      block.append(node("pre", passage.text), node("small", [passage.sourceId, passage.locator || passage.sectionId].join(" · ")));
      steps.append(block);
    }
    if (!candidate.evidence.length) steps.append(node("p", "Chưa có bước được dẫn nguồn.", "hint"));
    card.append(head, node("p", reasonText(candidate.reason), "reason"), terms);
    if (candidate.buildable === false && candidate.buildPreflight?.status === "blocked") {
      card.append(steps, node("p", "Chưa thể dựng gói. " + candidate.buildPreflight.reason, "error"));
      results.append(card);
      continue;
    }
    if (candidate.disposition === "Update") {
      const target = candidate.catalogTarget;
      const original = current.updateBases?.[candidate.id];
      const usable = typeof original === "string" && original.trim() && target?.revision &&
        /^[0-9a-f]{64}$/.test(target.baseSha256);
      if (usable) {
        const base = node("details", undefined, "base-skill");
        base.append(node("summary", "Đối chiếu hướng dẫn gốc"),
          node("p", target.name + " · " + target.revision, "hint"), node("pre", original));
        card.append(base);
        steps.querySelector("summary").textContent = "Các bước bổ sung và nguồn đối chiếu";
        const label = node("label", undefined, "base-approval");
        const approved = node("input");
        approved.type = "checkbox";
        approved.addEventListener("change", syncButtons);
        label.append(approved, "Tôi đã đối chiếu bản gốc, đồng ý giữ các hướng dẫn hiện có và thêm các bước được duyệt.");
        const download = node("button", "Dựng bản sao cá nhân · ZIP Preview", "primary");
        download.type = "button";
        download.disabled = true;
        download.addEventListener("click", () => build(candidate, approved));
        card.append(steps, label, download);
      } else {
        card.append(steps, node("p", "Chưa có bản gốc đã xác định phiên bản để duyệt cập nhật.", "hint"));
      }
    } else {
      card.append(steps);
    }
    if (candidate.disposition === "Create") {
      const download = node("button", "Dựng và tải ZIP Preview", "primary");
      download.type = "button";
      download.addEventListener("click", () => build(candidate));
      card.append(download);
    }
    results.append(card);
  }
}

function report(id, controller, error) {
  if (operation === controller) status(id, error.message || "Yêu cầu chưa hoàn tất.", true);
}

async function build(candidate, approval) {
  if (!current || operation || !current.plan.candidates.includes(candidate)) return;
  const selection = { handle: current.handle, planHash: current.plan.planHash, candidateId: candidate.id };
  if (candidate.disposition === "Update") {
    if (!approval?.checked || !current.updateBases?.[candidate.id]) return;
    selection.baseSha256 = candidate.catalogTarget.baseSha256;
  }
  const controller = begin();
  status("build-status", "Đang dựng và kiểm tra gói…");
  try {
    const response = await fetch("/api/build", { method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(selection) });
    await checkResponse(response);
    const blob = await response.blob();
    if (operation !== controller) return;
    if (response.headers.get("Content-Type") !== "application/zip" || response.headers.get("X-Skill-Status") !== "Preview") {
      throw new Error("Kết quả chưa có gói ZIP Preview hợp lệ.");
    }
    const proof = await fetch("/api/receipt", { method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...selection, receiptId: response.headers.get("X-Receipt-Id") }) });
    await checkResponse(proof);
    const receipt = await proof.json();
    const bytes = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
    const digest = Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, "0")).join("");
    if (operation !== controller) return;
    if (receipt.planHash !== selection.planHash || receipt.factoryVersion !== current.plan.factoryVersion ||
        receipt.skills?.[0]?.candidateId !== selection.candidateId || receipt.skills[0].archiveSha256 !== digest ||
        digest !== response.headers.get("X-Archive-SHA256")) {
      throw new Error("Biên nhận không khớp gói ZIP đã duyệt.");
    }
    const link = node("a");
    link.href = URL.createObjectURL(blob);
    link.download = candidate.name + ".zip";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    status("build-status", "Đã tạo " + link.download + ". Hãy cài và kiểm tra gói Preview trong trợ lý đích.");
    const evidence = node("a", "Tải biên nhận JSON");
    receiptUrl = URL.createObjectURL(new Blob([JSON.stringify(receipt, null, 2) + "\n"], { type: "application/json" }));
    evidence.href = receiptUrl;
    evidence.download = candidate.name + ".receipt.json";
    el("build-status").append(" ", evidence);
  } catch (error) { report("build-status", controller, error); }
  finally { finish(controller); }
}

form.addEventListener("input", (event) => { if (event.target !== picker) invalidate(); });
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (operation) return;
  invalidate();
  const controller = begin();
  status("request-status", "Đang phân tích các tài liệu đã chọn…");
  try {
    const response = await fetch("/api/plan", { method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json" }, body: readRequest() });
    await checkResponse(response);
    const data = await response.json();
    if (operation !== controller) return;
    current = data;
    showPlan();
    status("request-status", "Đã phân tích tài liệu.");
  } catch (error) { report("request-status", controller, error); }
  finally { finish(controller); }
});

sample.addEventListener("click", async () => {
  if (operation) return;
  invalidate();
  const controller = begin();
  try {
    const response = await fetch("/example.json", { signal: controller.signal });
    await checkResponse(response);
    const data = await response.json();
    if (operation !== controller) return;
    el("goal").value = data.goal;
    el("host").value = data.host;
    el("caps").value = data.capabilities.join(", ");
    sources.replaceChildren();
    for (const file of data.sources) addSource(file.name, file.markdown);
    status("request-status", "Đã điền mẫu Blender. Bạn có thể sửa trước khi phân tích.");
  } catch (error) { report("request-status", controller, error); }
  finally { finish(controller); }
});

addFiles.addEventListener("click", () => picker.click());
picker.addEventListener("change", async () => {
  const files = [...picker.files];
  picker.value = "";
  if (!files.length) return;
  invalidate();
  const controller = begin();
  try {
    const existing = readSources().filter((s) => s.markdown.trim());
    if (existing.length + files.length > MAX_SOURCES) throw new Error("Chỉ chọn tối đa 8 tài liệu.");
    if (files.some((f) => !/\.(md|markdown)$/i.test(f.name))) throw new Error("Hãy chọn tệp .md hoặc .markdown.");
    if (files.reduce((sum, f) => sum + f.size, 0) > LIMIT) throw new Error("Tổng kích thước tệp vượt quá 512 KiB.");
    const loaded = await Promise.all(files.map(async (f) => ({ name: f.name, markdown: await f.text() })));
    if (operation !== controller) return;
    const combined = existing.concat(loaded);
    if (new Set(combined.map((s) => s.name)).size !== combined.length) throw new Error("Hai tài liệu trùng tên.");
    sources.replaceChildren();
    for (const source of combined) addSource(source.name, source.markdown);
    status("request-status", "Đã thêm " + loaded.length + " tài liệu.");
  } catch (error) { report("request-status", controller, error); }
  finally { finish(controller); }
});

addSource("nguon.md", "");
invalidate();
