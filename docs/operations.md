# Skill Factory Full trên PC

Chọn máy Windows hoặc macOS có Node.js 24. Factory đọc tệp trên máy, dùng model của agent cho phần phân tích ghi chú khi thành viên cho phép. Portal và CLI không gọi dịch vụ AI. GitHub cung cấp mã, kiểm thử với dữ liệu tổng hợp và bộ cài. Lưu hồ sơ công việc ở nơi riêng của thành viên, ngoài repo, ngoài thư mục cài và ngoài các thư mục đồng bộ chưa được duyệt.

## Cài và tự kiểm tra

1. Lấy `personal-skill-factory.zip` và `SHA256SUMS` từ cùng một phiên bản đáng tin cậy của [repo Full](https://github.com/DElements-Lab/skill-factory-full-version). Khi chưa có Release, người thử có quyền repo có thể lấy artifact `personal-skill-factory-full` của lượt Actions đã đạt và giải nén lớp bao của GitHub trước. Xác nhận đúng repo, commit và mã băm của người phát hành trước khi chạy. SHA-256 dùng để phát hiện thay đổi.
2. Trong thư mục chứa hai tệp, chọn nhóm lệnh bên dưới. Dùng một thư mục đích mới. Nếu checksum khác, dừng và tải lại đúng bản.
3. Từ thư mục `personal-skill-factory` vừa giải nén, chạy các lệnh tự kiểm tra. Ghi lại `factoryVersion`. Đây là mã nội dung bên trong gói. Mã SHA-256 của tệp ZIP được lưu riêng trong `SHA256SUMS`.

### Windows PowerShell

```powershell
$zip = 'personal-skill-factory.zip'
$expected = ((Get-Content -Raw .\SHA256SUMS).Trim() -split '\s+')[0]
if ((Get-FileHash -Algorithm SHA256 $zip).Hash -ne $expected) { throw 'Sai SHA-256' }
if (Test-Path .\factory-new) { throw 'Chọn thư mục mới' }
Expand-Archive -LiteralPath $zip -DestinationPath .\factory-new
Set-Location .\factory-new\personal-skill-factory
```

### macOS Terminal

```sh
shasum -a 256 -c SHA256SUMS && mkdir factory-new && unzip -q personal-skill-factory.zip -d factory-new && cd factory-new/personal-skill-factory
```

### Trên cả hai hệ điều hành

```sh
node --version
node bin/personal-skill-factory.mjs --verify
node tools/verify-operations.mjs
```

Lệnh đầu phải hiện v24. Lệnh thứ hai đối chiếu từng tệp trong bản cài. Giá trị null chỉ dùng cho người phát triển đang chạy mã nguồn. Lệnh cuối dùng dữ liệu tổng hợp trong thư mục tạm để thử CLI, portal, trích dẫn và ZIP. Nó tự đóng máy chủ thử nghiệm. Kiểm thử này chưa đánh giá model hay quyền của agent đích.

## Chọn cách làm việc

**Portal cho SOP có cấu trúc.** Chạy `node apps/factory-web/server.mjs` và mở [trang nội bộ trên PC](http://127.0.0.1:4173). Chọn mẫu Blender, phân tích và so sánh từng bước với nguồn. Chỉ duyệt ứng viên đúng việc. Tải ZIP Preview và biên nhận riêng trước khi sửa yêu cầu hoặc đóng phiên. Nhấn Ctrl+C ở terminal để dừng. Phiên giữ kế hoạch tối đa 30 phút. Tiêu đề cấp hai trong tài liệu phải khớp công việc cần làm. Mỗi SOP có Trigger, Outcome, Requires nếu cần và từng bước đánh số kèm Check trên dòng kế tiếp.

**Agent cho ghi chú tự do.** Đặt toàn bộ thư mục `personal-skill-factory` trong một workspace cá nhân được phép, tại một trong các đường dẫn dưới đây. Kiểm tra thư mục có cả `SKILL.md` và `bin` ngay bên trong. Mở phiên mới, kiểm tra agent tìm đúng skill và có quyền đọc nguồn đã chọn, chạy Node.js 24 và ghi kết quả. Quyền trên máy chủ có thể khác quyền bên trong sandbox.

| Host | Thư mục trong workspace | Kiểm tra đầu tiên |
| --- | --- | --- |
| [Codex](https://learn.chatgpt.com/docs/build-skills) | `.agents/skills/personal-skill-factory` | Gọi `$personal-skill-factory` từ thư mục dự án. |
| [Gemini CLI](https://geminicli.com/docs/cli/skills/) | `.gemini/skills/personal-skill-factory` | Dùng `gemini skills list --all`. Kiểm tra cả quyền dùng model. |
| [OpenClaw](https://docs.openclaw.ai/tools/skills) | `skills/personal-skill-factory` | Dùng `openclaw skills info personal-skill-factory` trong môi trường thử được cấp quyền. |

**Gemini Web.** Chỉ cung cấp hướng dẫn SKILL.md và văn bản được phép gửi đến tài khoản đó. Yêu cầu trả về hai khối JSON hoàn chỉnh cho manifest và proposal, không tự duyệt. Lưu hai tệp trên máy cạnh đúng bản nguồn. Dùng các lệnh dưới đây để kiểm tra và quyết định ngay trên PC. Chỉ nhập từng skill cá nhân đã chọn nếu giao diện đích hỗ trợ. Nếu chỉ dán SKILL.md vào chat, ghi nhận là thử bằng văn bản.

## Một lượt có duyệt

Ví dụ lời yêu cầu cho agent

> Dùng personal-skill-factory. Tôi cần xuất GLB từ Blender cho bộ sưu tập bàn giao. Chỉ đọc studio-notes.md đã được phép dùng với model này. Hãy đề xuất số lượng và tên skill, nêu điều kiện bắt buộc, kết quả, công cụ và trích dẫn cho từng bước. Dừng để tôi quyết định.

Tạo thư mục `member` bên cạnh thư mục cài khi thử thủ công. Nếu dùng agent, đặt dữ liệu ở thư mục riêng bên ngoài cây skills và thay các đường dẫn ví dụ bằng đường dẫn thật. Mẫu JSON nằm trong SKILL.md. Tất cả lệnh sau chạy từ trong thư mục cài.

```sh
node bin/personal-skill-factory.mjs prepare ../member/manifest.json ../member/proposal.json
node bin/personal-skill-factory.mjs review ../member/manifest.json ../member/selection.json ../member/proposal.json
node bin/personal-skill-factory.mjs build ../member/manifest.json ../member/selection.json ../member/output-01 ../member/proposal.json
```

Với SOP có cấu trúc, bỏ đối số proposal cuối mỗi lệnh. Nếu có nguồn `sop-only`, bỏ hẳn lệnh prepare. Tự chạy review rồi build trong terminal riêng trên PC. Giữ cả đầu ra, biên nhận và màn hình duyệt ngoài các phiên AI chưa được phép. Cờ này hướng dẫn thao tác và chặn đầu ra qua đường ống. Nó không cách ly tệp khỏi tiến trình có quyền đọc trên PC. Dùng tệp lựa chọn và thư mục kết quả mới cho mỗi lượt. Khi review, chỉ gõ **y** nếu đồng ý. Enter từ chối. Từ chối một bước sẽ loại cả skill đó. Nếu không duyệt skill nào, dừng tại đây. Cất riêng hoặc loại bỏ mọi lựa chọn cũ trước khi xét lại. Từ chối trong phiên mới không thu hồi tệp cũ. Nếu dữ liệu, công cụ, bản cài, phạm vi hoặc bản gốc Update đổi, chạy lại từ prepare.

- **Create** dựng skill mới. **Reuse** chỉ tới skill đã đủ. **Update** giữ nguyên toàn bộ bản gốc đúng mã băm và chỉ nối bước mới. **Blocked** cần xử lý nguyên nhân trước khi xét lại. `buildable: false` cho biết vì sao đề xuất chưa dựng được.
- Một bản ghi lựa chọn lưu các bước mà người vận hành xác nhận. Tệp JSON có thể được tạo thủ công. Nó không xác thực danh tính người bấm duyệt. Chỉ cho phép agent ghi lựa chọn sau khi thành viên đã duyệt rõ ràng. Khi host chỉ đưa ra văn bản, người dùng chạy review trực tiếp.
- Đối chiếu cả điều kiện, ngoại lệ và mục tiêu. Một trích dẫn KYC có thật vẫn có thể sai phạm vi xuất GLB. Giữ điều kiện phê duyệt asset khi nguồn yêu cầu. Nếu hai tài liệu nói trái nhau, dừng và xác nhận tài liệu áp dụng. Chương trình kiểm tra chữ và vị trí, người duyệt quyết định ý nghĩa.

## Dữ liệu và đầu ra

Các hợp đồng JSON v1 nằm trong `config/personal/`. Manifest chỉ tới 1–8 nguồn UTF-8 .md, .markdown hoặc .txt, tổng tối đa 512 KiB. Dùng đường dẫn tương đối bên trong thư mục manifest. Chia kho lớn thành các phần đã chọn, giữ đoạn liên quan và ngoại lệ cùng nhau. Với repo hoặc NotebookLM, sử dụng bản xuất ghi rõ phiên bản nguồn. Dành `use: "sop-only"` cho nguồn chỉ được phép đọc theo SOP tại máy. Chỉ đặt `use: "proposal"` khi được phép dùng trong luồng đề xuất. Nếu bỏ trường này, thành viên vẫn phải xác nhận quyền trước khi model đọc tệp. Có thể khóa tên skill khi đã biết trước bằng `request.allowedSkillNames`. Catalog tùy chọn chỉ được chứa skill mà thành viên có quyền xem. Portal lấy đường dẫn catalog từ biến môi trường `SKILL_FACTORY_CATALOG` khi khởi động và đọc lại tệp trước khi dựng.

Mở `output-01/result/skills` để lấy từng ZIP. Chọn nhiều skill tạo thêm `bundle.zip`. Biên nhận `receipt.json` lưu riêng ở thư mục result. Giữ riêng nguồn, đề xuất, kế hoạch, lựa chọn và biên nhận. Kiểm tra mã băm từng ZIP và SKILL.md, thử một yêu cầu đúng phạm vi, một ngoại lệ buộc dừng và một yêu cầu ngoài phạm vi trên chính host đích. Ghi phiên bản, ngày, kết quả và công cụ thực sự đã chạy. Chỉ xem skill là đạt trên host đã kiểm đúng phiên bản. Biên nhận gốc vẫn ghi Preview.

## Cập nhật và quay lui

Giữ bộ cài cũ cùng checksum ngoài thư mục agent quét. Tải và kiểm tra bản mới ở thư mục riêng. Đóng portal, chuyển bản cũ ra khỏi thư mục skills, đưa bản mới vào đúng vị trí rồi mở phiên mới. Chạy lại ba lệnh tự kiểm tra và thử mẫu trước khi dùng dữ liệu thật. Khi lỗi, dừng phiên, chuyển bản mới ra ngoài, phục hồi đúng thư mục cũ, kiểm lại mã băm và chạy lại ví dụ. Tạo kế hoạch mới. Các skill cá nhân đã xuất chỉ thay đổi khi thành viên chủ động dựng và thay thế chúng.
