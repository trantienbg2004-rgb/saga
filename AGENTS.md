# SAGA: quy tắc làm việc cho Codex

Đọc [bối cảnh dự án](docs/SAGA_CONTEXT.md) trước khi sửa luồng đọc hoặc xuất bản. Repository này phục vụ SAGA, ứng dụng đọc kiến thức thế giới bằng tiếng Anh tại https://saga.id.vn/.

## An toàn Git và phát hành

- Trước mỗi giai đoạn, kiểm tra remote, nhánh, `git status`, phần diff chưa commit và `origin/main` mới nhất. Giữ nguyên thay đổi của người dùng và của phiên trước; không reset, ghi đè hoặc xóa dữ liệu để giải quyết xung đột. Báo người dùng khi gặp xung đột chưa rõ cách xử lý.
- Làm việc trên nhánh riêng. Không push trực tiếp lên `main`, merge, chạy workflow xuất bản trên production hoặc triển khai Cloudflare nếu người dùng chưa phê duyệt. Chỉ workflow xuất bản tự động (`.github/workflows/auto-wiki-publish.yml`) hoặc người dùng phê duyệt mới được phép push commit catalog lên `main`.
- Không đưa tài liệu ngữ cảnh (`AGENTS.md`, `docs/SAGA_CONTEXT.md`, `README.md`) vào commit khi chưa được người dùng đồng ý. Không đưa staging report, khóa API hay nội dung báo gốc đã scrape vào Git.
- Sau một giai đoạn quan trọng, cập nhật `docs/SAGA_CONTEXT.md` bằng kết quả đã kiểm chứng, giới hạn và việc tiếp theo; phân biệt mã đang sửa cục bộ với mã đã có trên `main` và website.

## Phạm vi và chi phí làm việc

- Trước mỗi nhiệm vụ, xác định phạm vi từ yêu cầu và bối cảnh dự án hiện có; chỉ đọc những file liên quan. Chỉ mở rộng khảo sát repository khi bối cảnh không đủ hoặc có bằng chứng cần truy nguyên thêm.
- Không tự mở rộng nhiệm vụ hay thêm tính năng chưa được yêu cầu. Sửa lỗi đơn giản ở phần liên quan và chạy kiểm thử phù hợp; thay đổi ảnh hưởng nhiều chức năng phải chạy đầy đủ các kiểm thử cần thiết.
- Tái sử dụng kết quả kiểm tra còn hiệu lực; chỉ chạy lại khi mã, dữ liệu hoặc môi trường thay đổi có thể ảnh hưởng đến kết quả. Không bỏ kiểm thử, xác minh nguồn tin, bảo mật hoặc cổng kiểm soát quan trọng chỉ để tiết kiệm token.
- Mặc định tối đa hai vòng tự sửa sau khi phát hiện lỗi; nếu vẫn chưa đạt, báo nguyên nhân, phần đã kiểm chứng và đề xuất bước tiếp theo. Báo cáo cuối ngắn gọn: đã làm gì, kết quả kiểm thử, vấn đề còn lại và quyết định cần người dùng đưa ra nếu có.

## Hợp đồng sản phẩm

- Reader hiện tải kho `public/wiki-reader/` (`contentType: "wiki"`). Giữ ba Level A1–A2, B1–B2, C1–C2 độc lập, kiểm soát bởi cổng CEFR (`evaluateArticleCEFR` và `evaluateAbsoluteCEFRGate` trong `scripts/wiki/cefrProfiler.mjs`). Bản đọc ngắn mục tiêu 5–6 trang trên khung điện thoại thông dụng, không cuộn dọc trong trang; điều chỉnh theo kích thước màn hình để không che chữ, không có trang một từ hoặc hàng trăm trang.
- Giữ nền giấy kem; vuốt ngang chuyển trang, vuốt dọc chuyển bài, đọc lại bài đã xuất bản khi hết bài mới. Bảo toàn Read, Words, Review, tra và lưu từ.
- **Khóa cứng giao diện Read hiện tại** (mốc chuẩn commit `ec3fde94` trên `main`): giữ nguyên bố cục ảnh nằm riêng phía trên chữ, căn giữa cả ảnh và chú thích (`caption`), giữ cỡ chữ và `line-height` đồng đều 100% giữa mọi trang và mọi Level, không cắt chuyển chữ giữa các trang làm lệch nội dung, và giữ khoảng trống an toàn phía trên thanh chuyển trang. Tuyệt đối **không tự ý thay đổi** giao diện, kích thước chữ, căn lề/kích thước ảnh hoặc khoảng cách trang của Read (`src/App.css`, `src/App.jsx`, `src/styles/page-frame.css`); nếu có đề xuất thay đổi, phải hỏi và được người dùng đồng ý trước khi sửa.
- Ảnh chỉ dùng khi có chứng cứ quyền sử dụng của **từng ảnh** (Wikimedia Commons `CC BY`, `CC BY-SA`, `CC0`, `Public Domain`), ghi tác giả, giấy phép và liên kết nguồn; loại bỏ ảnh y khoa đồ họa/ghê rợn.
- Giữ cổng kiểm tra nguồn, bản quyền, độ trung thực, CEFR và cấu trúc trước xuất bản. Mục tiêu chi phí vận hành là 0 đồng; giới hạn số lần gọi Gemini, xoay vòng khóa miễn phí và dừng khi hết quota.

## Bản đồ mã và kiểm tra

- Giao diện & từ điển: `src/App.jsx`, `src/App.css`, `src/lib/`, `src/services/dictionaryService.js`. Kho đang đọc: `public/wiki-reader/manifest.json`, các shard JSON và `catalog-index-*.json`. Từ điển tĩnh: `public/dict/`.
- Ba pipeline nội dung:
  1. **Wiki Auto-Publish (đang hoạt động):** `scripts/build_wiki_queue.mjs`, `scripts/publish_wiki_batch.mjs`, `scripts/wiki/`, `.github/workflows/auto-wiki-publish.yml`.
  2. **Studio / External Import (thủ công):** `scripts/prepare_studio_batch.mjs`, `scripts/import_external_batch.mjs`.
  3. **News Discover (tạm ngưng / không có lịch chạy):** `scripts/discover-collect.mjs`, `scripts/discover-live-qa.mjs`, `scripts/discover-publish.mjs`, `scripts/discover/`.
- QA & chỉ mục: `scripts/build-reader-index.mjs`, `scripts/lore-verify.mjs`.
- Trước bàn giao chạy `npm test`, `node scripts/lore-verify.mjs`, `npm run lint`, `npm run build`, `git diff --check`; kiểm tra trình duyệt khi cần.
