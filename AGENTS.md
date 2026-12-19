# SAGA — hướng dẫn chung cho AI

SAGA (https://saga.id.vn/): học tiếng Anh qua kiến thức thế giới và ôn từ.
React/Vite, ESM, npm: `src/main.jsx` → `src/App.jsx`. Chốt phạm vi và rủi ro.

## Lệnh theo nhu cầu

| Lệnh | Dùng khi |
| --- | --- |
| `npm run dev` | Xem UI; mở server 0.0.0.0:3000. |
| `node --test scripts/test/page-contract.test.mjs` | Test khung trang; test khác xem bản đồ. |
| `npm test` / `npm run lint` | Suite Node / Oxlint khi bàn giao. |
| `node scripts/lore-verify.mjs` | Kiểm kho Wiki, ảnh và CEFR khi bàn giao. |
| `npm run build` | Guard → dọn index Wiki cũ → kiểm kho → Vite. Bảo vệ dữ liệu trước: CI có thể khôi phục/dọn public. |
| `git diff --check` | Sau sửa; kiểm riêng file mới, thêm `--cached` nếu đã stage. |

## Chọn đúng phần, không nạp cả docs

| Cần làm | Đọc/sửa đúng phần khi thay đổi |
| --- | --- |
| Biết vị trí | Tới thẳng symbol, caller và test. |
| Chưa rõ đường đi | [Bản đồ](docs/PROJECT_MAP.md): module, chức năng, symbol, điểm vào hoặc test đổi. |
| Tiếp tục, bàn giao | [Trạng thái](docs/CURRENT_STATUS.md): mốc, kết quả, việc dở, blocker, bước tiếp. |
| Sửa luồng đọc, xuất bản hoặc kiến trúc | [Bối cảnh](docs/SAGA_CONTEXT.md): công nghệ, nghiệp vụ, luồng dữ liệu. |
| Xem xét lựa chọn dài hạn | [Quyết định](docs/DECISIONS.md): chỉ ghi khi đã xác nhận. |
| Nội dung, catalog, pipeline Wiki | [Wiki](docs/SAGA_WIKI_PROGRESS.md): tiến độ, vận hành đã kiểm chứng. |
| Truy nguyên | [Kho cũ](docs/archive/) chỉ cho regression, migration, quyết định/hành vi cũ, yêu cầu lịch sử hoặc khi chứng cứ hiện hành thiếu. |

## Bất biến sản phẩm

- Reader chỉ nhận `contentType: "wiki"` từ `public/wiki-reader/`; không đưa News/Lore cũ
  vào feed, không xóa kho lưu trữ hoặc shard đã phát hành. Ba bản độc lập A1–A2, B1–B2, C1–C2.
- 5–6 trang trên điện thoại phổ biến là mục tiêu; thích ứng, không cuộn dọc trong trang,
  mất chữ, trang một từ hay hàng trăm trang. Vuốt ngang đổi trang, dọc đổi bài, hết bài mới thì đọc lại.
- **Khóa Read** (mốc `ec3fde94`): nền giấy kem, ảnh riêng trên chữ, ảnh và chú thích căn giữa,
  cỡ chữ và line-height đồng đều mọi trang/cấp, đúng văn bản, khoảng an toàn trên thanh trang.
  Khóa cả font, lề, ảnh, bố cục và khoảng cách, kể cả `src/styles/page-frame.css`.
- Bảo toàn Read, Words, Review, tra/lưu từ, lịch sử và tiến độ kể cả offline và khi đổi tài khoản.
- Không bịa nguồn, số liệu, trích dẫn. Đối chiếu mẫu với nguồn; test không bảo đảm sự thật.
  Từng ảnh cần chứng cứ Wikimedia Commons (CC BY, CC BY-SA, CC0 hoặc Public Domain),
  tác giả, giấy phép và liên kết. Loại ảnh y khoa đồ họa/ghê rợn; thiếu ảnh không được hạ cổng.
- Mục tiêu 0 đồng: giới hạn lượt Gemini, chỉ xoay khóa miễn phí được phép trong hạn mức, hết quota thì dừng.

## Git theo rủi ro và quyền

- **G0 · Chỉ đọc:** chỉ kiểm Git khi cần phiên bản/nguồn gốc.
- **G1 · Sửa nhỏ:** kiểm thư mục, `git status -sb`, thay đổi sẵn có ở file đích và diff sau sửa.
- **G2 · Module/nhiều file:** G1 + HEAD, staged/unstaged, untracked, phụ thuộc và diff theo phạm vi.
  Kiểm upstream khi cần bản mới.
- **G3 · Tiếp nhận:** so nhánh, HEAD, working tree với mốc bàn giao.
- **G4 · Git/phát hành:** G2 + root, remote, fetch nhánh đích và `origin/main`, quyền, CI, trigger,
  phạm vi production. Chỉ stage hunk của mình, xem toàn bộ staged diff và commit sắp push; xác minh SHA remote.
- **ALWAYS:** đọc, kiểm Git, sửa local đúng việc trên nhánh riêng, test an toàn, lưu và bàn giao.
- **ASK FIRST:** xin phép riêng commit, push (kể cả tài liệu), PR, merge, deploy Cloudflare, xuất bản,
  chạy workflow phát hành/bật lịch, sửa production, tác động bên ngoài, tính phí, đổi quy tắc bảo vệ hay UI Read.
  Không hỏi lại quyền đã cấp đúng việc. Catalog lên `main` chỉ qua phát hành được duyệt.
- **NEVER:** tự mở rộng quyền/mục tiêu, hạ cổng, bịa kết quả, force push, tự stash/reset, ghi đè,
  xóa dữ liệu hay chọn nguyên một phía khi xung đột. Báo nếu chưa rõ. Không lộ khóa, dữ liệu cá nhân;
  không đưa bí mật, staging report hay bài gốc scrape vào Git hoặc bộ nhớ.

## Kiểm tra theo phạm vi

| Phạm vi | Kiểm sớm theo bản đồ |
| --- | --- |
| Markdown | Link, anchor, đường dẫn, symbol và caller, nhất quán, bí mật, diff; không build. |
| CSS/UI nhỏ | Khóa Read, vùng đổi, responsive và lint. |
| Reader | Hợp đồng trang, phân trang, hình học, cử chỉ, khung mobile và bất biến Read. |
| Dictionary | Token, glossary, tra cứu, xếp nghĩa theo ngữ cảnh. |
| Words | Lưu nghĩa, IndexedDB, tương thích dữ liệu cũ. |
| Review | Hàng đợi, lịch SRS, cloze, layout mobile. |
| Storage/sync | Lưu local, IndexedDB, merge, offline, outbox, đổi tài khoản và phục hồi. |
| Wiki | Nguồn, độ trung thực, quyền và ghi công, ảnh, catalog, `evaluateArticleCEFR`, `evaluateAbsoluteCEFRGate`, từ điển, hợp đồng, gate xuất bản và layout. |
| Build/deploy | Guard, kiểm Wiki, Vite, CI, manifest và bản phát hành. |

Bàn giao sản phẩm: đủ test, kiểm kho, lint, build, diff; UI thử desktop và điện thoại.
Trước commit/push: so phạm vi và hiệu lực test. Trước production: kiểm gate, CI, bản đích;
sau đó so manifest và hành vi live. Tái dùng kết quả khi mã, dữ liệu và môi trường không đổi.

## Làm việc và phục hồi

- Tìm symbol trước ở App, `src/services/dictionaryService.js`, `scripts/wiki/cefrProfiler.mjs`.
  Không quét lại repo, lịch sử, dependency, cache, binary hay build. Với shard, index, từ điển:
  schema → metadata → thống kê → mẫu → truy vấn đích. Mở rộng nếu thiếu chứng cứ hoặc rủi ro cao.
- Sửa tối thiểu, không thêm dependency/refactor, gọi lại tool hay nhân agent vô ích.
  Giữ pass/fail, exit code, lỗi và cảnh báo. Đổi giả thuyết khi lỗi; mặc định tối đa hai vòng tự sửa.
- “Tiếp tục”, đổi AI hoặc gián đoạn: G3, xem diff đích kể cả staged/file mới, so thay đổi từ mốc và remote
  khi liên quan. Mốc sai thì kiểm mã trực tiếp. Tìm việc chưa ghi, không quy mọi sửa đổi cho phiên cuối.
  Sửa sai lệch có chứng cứ, tiếp tục nếu đủ quyền và mục tiêu; chỉ hỏi phần thiếu.
- **AI tự lưu local, không cần nhắc** sau mốc lớn, lỗi quan trọng, thay đổi chức năng, phát hiện sai lệch,
  khi bị chặn, trước khi kết thúc việc dài hoặc mất ngữ cảnh nếu biết trước. Không tự lưu khi đã dừng.
- Trước khi ghi, so theo nhánh, phạm vi và thời điểm để giữ việc phiên khác. Sửa đúng phần;
  giữ lịch sử, thay trạng thái cũ, không nối log/chat/diff. Chỉ đổi quy tắc đã xác nhận.
  Không ghi vì sửa vặt, timestamp hay chính commit tài liệu. Chưa được phép Git vẫn lưu local.
- So yêu cầu, test, diff và bàn giao. Báo ngắn bằng tiếng Việt kết quả, giới hạn, bước tiếp;
  phân biệt local, commit, push, merge và live. Máy/worktree khác có thể không thấy việc chưa đồng bộ.
