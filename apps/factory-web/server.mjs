// Single-user loopback portal. Plan handles expire and are held only in memory.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { discoverPersonalRequest } from "../../lib/personal/discover.mjs";
import { bindRelease, verifyInstallation } from "../../lib/personal/install.mjs";
import { buildPersonalSkill, planWithBuildability } from "../../lib/personal/build.mjs";
import { sha256 } from "../../lib/skillfile.mjs";

const LIMIT = 512 * 1024;
const MAX_PLANS = 32;
const TTL = 30 * 60 * 1000;
const factoryVersion = verifyInstallation();
const assets = new Map([
  ["/", ["./public/index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["./public/app.js", "text/javascript; charset=utf-8"]],
  ["/style.css", ["./public/style.css", "text/css; charset=utf-8"]],
  ["/example.json", ["./example.json", "application/json; charset=utf-8"]],
].map(([url, [file, type]]) => [url, { body: readFileSync(new URL(file, import.meta.url)), type }]));

function failure(status, message) {
  return Object.assign(new Error(message), { status });
}

async function jsonBody(req) {
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    throw failure(415, "Gửi yêu cầu dưới dạng JSON.");
  }
  if (Number(req.headers["content-length"]) > LIMIT) throw failure(413, "Tổng dữ liệu vượt quá 512 KiB.");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > LIMIT) throw failure(413, "Tổng dữ liệu vượt quá 512 KiB.");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw failure(400, "Dữ liệu JSON không hợp lệ."); }
}

function makeRequest(body, id, catalog) {
  if (!body || typeof body.goal !== "string" || !body.goal.trim() || body.goal.length > 2000 ||
      typeof body.host !== "string" || !body.host.trim() || body.host.length > 120 ||
      !Array.isArray(body.capabilities) || body.capabilities.length > 40 ||
      !body.capabilities.every((v) => typeof v === "string" && v.trim() && v.length <= 120)) {
    throw failure(400, "Kiểm tra mục tiêu, nền tảng và danh sách khả năng.");
  }
  if (!Array.isArray(body.sources) || !body.sources.length || body.sources.length > 8) {
    throw failure(400, "Chọn từ một đến tám tài liệu Markdown.");
  }
  const names = new Set();
  const sources = body.sources.map((source) => {
    if (!source || typeof source.name !== "string" || !source.name.trim() || source.name.length > 180 ||
        typeof source.markdown !== "string" || !source.markdown.trim()) {
      throw failure(400, "Mỗi tài liệu cần có tên và nội dung Markdown.");
    }
    const name = source.name.trim();
    if (names.has(name)) throw failure(400, "Hai tài liệu trùng tên. Hãy đổi tên một tài liệu.");
    names.add(name);
    return { id: name, revision: sha256(source.markdown), markdown: source.markdown };
  });
  return discoverPersonalRequest({ id, ownerId: "local-member", goal: body.goal, host: body.host,
    capabilities: body.capabilities, sources, catalog });
}

function sendJson(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

export function createLocalPortal({ catalog: entries = [], catalogPath } = {}) {
  if (!Array.isArray(entries)) throw new Error("Local catalog must be an array of pinned skills");
  function readCatalog() {
    try {
      const catalog = catalogPath ? JSON.parse(readFileSync(catalogPath, "utf8").replace(/^\uFEFF/u, "")) : entries;
      if (!Array.isArray(catalog)) throw new TypeError();
      return { catalog, digest: sha256(JSON.stringify(catalog)) };
    } catch {
      throw failure(409, "Không đọc được danh mục. Kiểm tra tệp và phân tích lại.");
    }
  }
  const plans = new Map();
  function prune() {
    for (const [key, record] of plans) if (record.expires <= Date.now()) plans.delete(key);
  }
  const cleanup = setInterval(prune, 60_000).unref();
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const expectedHost = "127.0.0.1:" + server.address().port;
      if (req.headers.host !== expectedHost) throw failure(403, "Địa chỉ truy cập không hợp lệ.");
      const asset = assets.get(req.url);
      if (req.method === "GET" && asset) {
        res.writeHead(200, { "Content-Type": asset.type });
        res.end(asset.body);
        return;
      }
      if (req.method !== "POST" || !["/api/plan", "/api/build", "/api/receipt"].includes(req.url)) throw failure(404, "Không tìm thấy.");
      if (req.headers.origin !== "http://" + expectedHost) throw failure(403, "Yêu cầu phải đến từ trang Skill Factory này.");
      prune();
      const body = await jsonBody(req);
      if (verifyInstallation() !== factoryVersion) {
        throw failure(409, "Phiên bản Factory đã đổi. Hãy khởi động lại và duyệt kế hoạch mới.");
      }
      if (req.url === "/api/plan") {
        const { catalog, digest } = readCatalog();
        const handle = randomBytes(24).toString("hex");
        const input = makeRequest(body, randomBytes(16).toString("hex"), catalog);
        const { plan, build } = bindRelease(planWithBuildability(input), [],
          (selection) => buildPersonalSkill(input, selection), factoryVersion);
        if (plans.size >= MAX_PLANS) plans.delete(plans.keys().next().value);
        plans.set(handle, { build, digest, receipts: new Map(), expires: Date.now() + TTL, busy: false });
        const updateBases = {};
        for (const row of plan.candidates) {
          if (row.disposition !== "Update" || !row.catalogTarget?.baseSha256) continue;
          const entry = catalog.find((item) => item.id.trim() === row.catalogTarget.id);
          if (entry?.base?.sha256 === row.catalogTarget.baseSha256) updateBases[row.id] = entry.base.skillText;
        }
        sendJson(res, 200, { handle, plan, updateBases });
        return;
      }
      const record = plans.get(body?.handle);
      if (!record || record.expires <= Date.now()) throw failure(404, "Đề xuất đã hết hạn. Hãy phân tích lại.");
      if (record.digest !== readCatalog().digest) {
        plans.delete(body.handle);
        throw failure(409, "Danh mục đã thay đổi. Hãy phân tích và duyệt lại.");
      }
      const fields = ["handle", "planHash", "candidateId", "baseSha256"];
      if (req.url === "/api/receipt") fields.push("receiptId");
      if (Object.keys(body).some((key) => !fields.includes(key))) throw failure(422, "Lựa chọn có trường không hợp lệ.");
      if (req.url === "/api/receipt") {
        const saved = record.receipts.get(body.candidateId);
        if (!saved || saved.id !== body.receiptId || saved.receipt.planHash !== body.planHash ||
            saved.receipt.updateBase?.sha256 !== body.baseSha256) throw failure(404, "Không tìm thấy biên nhận đã chọn.");
        sendJson(res, 200, { version: 1, status: "Preview", planHash: saved.receipt.planHash,
          ...(factoryVersion && { factoryVersion }), skills: [saved.receipt] });
        return;
      }
      if (record.busy) throw failure(409, "Gói kỹ năng đang được dựng.");
      record.busy = true;
      try {
        const selection = { planHash: body.planHash, candidateId: body.candidateId };
        if (body.baseSha256 !== undefined) selection.baseSha256 = body.baseSha256;
        const { archive, receipt } = await record.build(selection);
        const id = randomBytes(24).toString("hex");
        record.receipts.set(receipt.candidateId, { id, receipt });
        res.writeHead(200, {
          "Content-Type": "application/zip", "Content-Length": archive.length,
          "Content-Disposition": 'attachment; filename="' + receipt.name + '.zip"',
          "X-Skill-SHA256": receipt.skillSha256, "X-Archive-SHA256": receipt.archiveSha256,
          "X-Skill-Status": receipt.status, "X-Receipt-Id": id,
        });
        res.end(archive);
      } finally { record.busy = false; }
    } catch (err) {
      if (!res.headersSent) sendJson(res, err.status ?? 422, { error: err.message });
      else res.destroy();
    }
  });
  server.on("close", () => { clearInterval(cleanup); plans.clear(); });
  return server;
}

const entry = process.argv[1];
if (entry && existsSync(entry) && realpathSync.native(entry) === realpathSync.native(fileURLToPath(import.meta.url))) {
  const port = Number(process.env.PORT ?? 4173);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT must be between 0 and 65535");
  const server = createLocalPortal({ catalogPath: process.env.SKILL_FACTORY_CATALOG });
  server.listen(port, "127.0.0.1", () => console.log("Skill Factory: http://127.0.0.1:" + server.address().port));
}
