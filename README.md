# Skill Factory Full Version

Skill Factory Full giúp từng thành viên chuyển nguồn được phép thành skill cá nhân có dẫn chứng, ca kiểm thử và gói cài. GitHub lưu mã nguồn và phát hành bản cài. Chương trình Node.js chạy trên PC của thành viên.

**[Cài, kiểm tra và quay lui trên Windows hoặc macOS](docs/operations.md)** · [Hướng dẫn agent](distribution/personal-skill-factory/SKILL.md) · [Kiểm thử tự động](https://github.com/DElements-Lab/skill-factory-full-version/actions)

Bản đang thử cần Node.js 24. Chạy `node tools/verify-operations.mjs` trong repo hoặc trong bộ cài đã giải nén để thử với nguồn tổng hợp. Lệnh tự kiểm tra chạy trên PC. Việc xác nhận một model và quyền thực thi của từng host cần được nghiệm thu riêng. Mọi gói skill cá nhân nhận trạng thái Preview khi dựng.

## Kết quả cho thành viên

Một thành viên Windows hoặc macOS tải được bản Full theo phiên bản, cài trong agent hoặc mở portal local. Từ SOP, ghi chú Markdown/TXT, bản sao repo hoặc bản xuất NotebookLM được phép, họ có thể xem **0, 1 hoặc nhiều đề xuất**, hiểu vì sao nên tạo, dùng lại, cập nhật hoặc tạm dừng, rồi chỉ chọn những skill cần dựng.

Bản phát hành có hai loại đầu ra:

- **Bản cài Factory** gồm `SKILL.md` điều phối, CLI Node.js, portal local, ví dụ tổng hợp, hướng dẫn cài/cập nhật/quay lui và SHA-256.
- **Kết quả cá nhân** gồm một ZIP cho mỗi skill đã chọn, ZIP tổng khi chọn nhiều, và biên nhận local ghi phiên bản Factory, lựa chọn, nguồn đã đối chiếu, mã băm đầu ra và trạng thái kiểm thử. Gói giữ trạng thái **Preview** cho tới khi chính phiên bản đó chạy đạt ca nghiệm thu trong ứng dụng đích.

## Mốc tham chiếu trước khi tách repo

Bản tham chiếu đã chạy từ gói giải nén trong CI Windows và macOS. Toàn bộ 261 bài kiểm thử đạt. Codex, Gemini CLI và OpenClaw đã nhận diện skill trong workspace thử nghiệm. Kết quả phát hiện skill và CI của chương trình là hai kiểm tra riêng với luồng agent dùng model, duyệt và dựng gói trên từng host. [Mã tham chiếu tại `7876cca`](https://github.com/DElements-Lab/skill-factory/commit/7876ccaa985c986a3c7849601cba7b60c64692c6) · [Draft PR #43](https://github.com/DElements-Lab/skill-factory/pull/43) · [CI tham chiếu](https://github.com/DElements-Lab/skill-factory/actions/runs/48751933388)

Bản Light phục vụ người dùng muốn một tệp hướng dẫn để nạp trực tiếp. Hai bản có tên skill và kênh phân phối riêng. [Repo Light](https://github.com/DElements-Lab/skill-factory-light-version)

## Chạy bản Full độc lập

Dùng Node.js 24 từ thư mục chứa repo. Các lệnh sau dùng trình kiểm tra và mẫu tổng hợp đi kèm.

```sh
node --test
node tools/package-personal-factory.mjs ../factory-package
node apps/factory-web/server.mjs
```

Chương trình đóng gói ghi `personal-skill-factory.zip` và `SHA256SUMS` trong thư mục đầu ra mới. Giải nén ZIP để thấy thư mục `personal-skill-factory`. Mở portal tại `http://127.0.0.1:4173` trên chính PC, hoặc dùng `node bin/personal-skill-factory.mjs --help` từ thư mục đã giải nén. [Hướng dẫn điểm vào trong agent](distribution/personal-skill-factory/SKILL.md)

Lõi cá nhân trong repo này tiếp nhận SOP và đề xuất AI đã có dẫn chứng, kiểm tra lựa chọn rồi xuất ZIP Preview bằng cùng quy tắc trên portal và CLI. Hãy dùng dữ liệu tổng hợp cho lượt thử đầu và lưu dữ liệu công việc trong thư mục cá nhân bên ngoài repo.

## Duyệt bằng chứng

Với ghi chú tự do, `prepare` đặt bước do AI viết bên cạnh dẫn chứng chính xác trong `evidence.steps`. Lệnh `review` hiển thị nguồn và dòng để thành viên xác nhận từng bước. Từ chối một bước loại cả ứng viên. Lệnh `build` đọc lại dữ liệu và kiểm lựa chọn, thứ tự các bước đã duyệt, giới hạn nguồn, mã phiên bản và bản gốc khi cập nhật. Xem [hợp đồng đầu vào và đầu ra](config/personal/). Lựa chọn JSON là bản ghi quyết định do bên gọi cung cấp. Chương trình không xác thực danh tính thành viên hay tự chứng minh ý nghĩa của trích dẫn.

## Luồng vận hành

1. **Chọn việc và nguồn.** Thành viên nêu công việc lặp lại, điều kiện kích hoạt, kết quả cần giao và công cụ mà host có. V1 đọc các tệp Markdown/TXT đã chọn và catalog được phép. Bản sao GitHub và bản xuất NotebookLM đi vào cùng định dạng tệp có thể đối chiếu. Giữ tên nguồn, phiên bản hoặc mã băm, vị trí đoạn và giới hạn sử dụng theo từng nguồn.
2. **Đề xuất.** SOP có cấu trúc đi thẳng vào chương trình local. Với ghi chú tự do, model của agent phân tích phần tài liệu được phép xử lý bằng model đó. Agent đề xuất số lượng, tên, lý do, trigger, outcome, các bước, ca kiểm thử và trích dẫn. Gom các bước phục vụ cùng một kết quả. Tách các công việc người dùng có thể yêu cầu và nghiệm thu độc lập.
3. **Đối chiếu và duyệt.** Một lõi dùng chung đọc lại tệp nguồn để kiểm trích dẫn, phát hiện đoạn thiếu hoặc mơ hồ, kiểm catalog và khả năng host. Trình bày Tạo mới (Create), Dùng lại (Reuse), Cập nhật (Update) hoặc Tạm dừng (Blocked) và khả năng dựng theo từng ứng viên. Thành viên kiểm tra ý nghĩa, ngoại lệ và phạm vi của đề xuất, rồi duyệt đúng ứng viên. Nếu host chỉ có thể soạn JSON, thành viên xác nhận việc xuất trên PC. Update đối chiếu bản gốc và duyệt phạm vi thay đổi. Thay tài liệu, bản cài, ứng viên đã duyệt hoặc bản gốc cần được xem xét và xác nhận lại.
4. **Dựng rồi xuất.** CLI và portal gọi chung bộ dựng và validator. Mỗi skill được dựng và kiểm riêng, sau đó mở lại ZIP để đối chiếu nội dung và mã băm. Một lượt chọn nhiều chỉ xuất bộ kết quả khi các ứng viên đã chọn đều đạt. Reuse dẫn tới skill hiện có. Blocked trả về điều kiện cần giải quyết.
5. **Cài, thử và cập nhật.** Thành viên lấy đúng phiên bản từ GitHub Release, đối chiếu checksum, giải nén và cài vào host. Giữ bản trước để quay lui. Skill tạo ra có vòng đời riêng với phiên bản Factory.

| Môi trường | Điểm vào và bằng chứng cần có |
| --- | --- |
| **Codex local** | Cài skill điều phối vào workspace. Nghiệm thu một lượt model đề xuất, thành viên chọn và CLI local xuất ZIP từ bản cài sạch. |
| **Gemini CLI** | Cài gói trong workspace mà agent có quyền đọc nguồn và chạy Node.js. Nghiệm thu trên phiên thật. |
| **OpenClaw** | Cài gói vào workspace được phép. Nghiệm thu trong đúng môi trường sandbox với quyền đọc và thực thi đã thiết lập. |
| **Gemini Web** | Phân tích bằng Gemini, chuyển đề xuất JSON sang PC, chạy bước kiểm và xuất local, rồi nhập từng skill đầu ra theo định dạng hỗ trợ. Nghiệm thu bằng tài khoản thử được phép. |
| **Portal local** | Chạy trên máy thành viên. V1 hỗ trợ SOP có cấu trúc và làm đối chứng với CLI khi dựng cùng SOP. |

## Blueprint thi công

| Mốc | Bàn giao | Điều kiện hoàn thành |
| --- | --- | --- |
| **1. Tách lõi Full** | Đưa phần personal planner, bộ chuẩn hóa, builder, CLI, portal và trình đóng gói từ bản tham chiếu về repo này sau khi rà phụ thuộc. | Gói cài vận hành độc lập. Kiểm tra danh sách tệp đóng gói để loại các mô-đun và cấu hình dành riêng cho xuất bản nội bộ, dịch vụ model của bộ phát hành, Harness và thông tin đăng nhập. So sánh nội dung từng SKILL.md và kết quả từ chối với mẫu tham chiếu. Điều chỉnh các điều kiện CI đang ghi tên repo cũ để công việc phát hành chạy đúng đích. |
| **2. Khóa hợp đồng đầu vào và duyệt** | Chuẩn hóa manifest, proposal, plan, selection và receipt. Tách trích dẫn gốc khỏi văn bản do AI tổng hợp. | Thiếu nguồn, trích dẫn sai/mơ hồ, capability thiếu, trùng hoặc lẫn phạm vi, lựa chọn cũ và bản Update sai đều có ca thử. Chương trình kiểm tra được dữ liệu tham chiếu. Người dùng xác nhận được nội dung do AI suy ra. |
| **3. Kiểm cả hành trình trên host** | Chạy từ bản cài sạch trên Windows và macOS. Lấy một SOP có cấu trúc, một tập ghi chú tự do và một ca nguồn mâu thuẫn làm dữ liệu tổng hợp. | Portal và CLI dựng cùng nội dung từ cùng SOP. Chạy thử điểm vào agent và luồng Gemini Web theo bảng trên. Lưu bằng chứng tải/cài, duyệt, ZIP và ca kiểm hành vi của skill đích. |
| **4. Phát hành Full** | CI của repo mới xây gói từ commit hoặc tag, chạy kiểm tra bằng dữ liệu tổng hợp, tạo checksum và phát hành nội bộ sau nghiệm thu. Thêm hướng dẫn vận hành và quay lui. | Thành viên mới tải bản phát hành và tự hoàn tất quy trình. Thử nâng cấp và quay lui trên hai hệ điều hành. Repo phát hành và tài liệu đều biết chính xác phiên bản đang dùng. |

## Ca nghiệm thu quyết định

- **Đúng phạm vi.** Tài liệu chứa Blender và KYC. Mục tiêu xuất GLB chỉ đề xuất skill Blender. Nếu có điều kiện duyệt asset áp dụng trực tiếp, giữ nó trong quy trình xuất. Thử thêm một trích dẫn có thật nhưng không liên quan để xác nhận bước duyệt loại được đề xuất suy diễn sai. Chạy ca này với **đề xuất do model thực tế tạo**, đồng thời kiểm đường từ đề xuất đến gói.
- **Đúng số lượng.** Catalog đã có skill phù hợp thì Reuse. Hai công việc độc lập có đủ dẫn chứng thì đề xuất hai skill. Lượt chọn một chỉ xuất skill được chọn. Nguồn thiếu hoặc mâu thuẫn thì dừng và nêu đúng điều kiện cần xác nhận.
- **Đúng phiên bản và dữ liệu.** ZIP dựng từ gói cài mới có checksum hợp lệ. Kế hoạch cũ bị từ chối sau khi đổi dữ liệu hoặc bản cài. Thử sửa một tệp sau khi giải nén và xác minh kiểm tra cài đặt phát hiện sai lệch. Tệp nguồn, trích dẫn và biên nhận cá nhân nằm trong phạm vi xử lý được thành viên chấp thuận. CI GitHub dùng dữ liệu tổng hợp.
