# SAGA: quy tắc làm việc cho Codex

Đọc [bối cảnh dự án](docs/SAGA_CONTEXT.md) trước khi sửa luồng đọc hoặc xuất bản. Repository này phục vụ SAGA, ứng dụng đọc kiến thức thế giới bằng tiếng Anh tại https://saga.id.vn/.

## An toàn Git và phát hành

- Trước mỗi giai đoạn, kiểm tra remote, nhánh, `git status`, phần diff chưa commit và `origin/main` mới nhất. Giữ nguyên thay đổi của người dùng và của phiên trước; không reset, ghi đè hoặc xóa dữ liệu để giải quyết xung đột. Báo người dùng khi gặp xung đột chưa rõ cách xử lý.
- Làm việc trên nhánh riêng. Không push trực tiếp lên `main`, merge, chạy workflow xuất bản trên production hoặc triển khai Cloudflare nếu người dùng chưa phê duyệt. Chỉ workflow xuất bản tự động (`.github/workflows/saga-auto-publish.yml`) hoặc người dùng phê duyệt mới được phép push commit catalog lên `main`.
- Không đưa tài liệu ngữ cảnh (`AGENTS.md`, `docs/SAGA_CONTEXT.md`, `README.md`) vào commit khi chưa được người dùng đồng ý. Không đưa staging report, khóa API hay nội dung báo gốc đã scrape vào Git.
- Khi tiếp tục, đọc mục Bàn giao trong [bối cảnh](docs/SAGA_CONTEXT.md) trước, đối chiếu nhánh và diff từ mốc đã xác minh. Sau mỗi giai đoạn quan trọng, tự thay mục này bằng trạng thái ngắn: commit đã kiểm tra, bằng chứng, việc còn chặn và bước tiếp theo. Tách nhánh thử nghiệm khỏi production.

## Phạm vi và chi phí làm việc

- Trước mỗi nhiệm vụ, xác định phạm vi từ yêu cầu và bối cảnh dự án hiện có; chỉ đọc những file liên quan. Chỉ mở rộng khảo sát repository khi bối cảnh không đủ hoặc có bằng chứng cần truy nguyên thêm.
- Không tự mở rộng nhiệm vụ hay thêm tính năng chưa được yêu cầu. Sửa lỗi đơn giản ở phần liên quan và chạy kiểm thử phù hợp; thay đổi ảnh hưởng nhiều chức năng phải chạy đầy đủ các kiểm thử cần thiết.
- Tự lưu và dùng lại checkpoint pipeline còn khớp đầu vào. Chỉ đọc log liên quan; với CI dài, chờ kết quả thay vì liên tục truy vấn. Tái sử dụng kết quả kiểm tra còn hiệu lực; chỉ chạy lại khi mã, dữ liệu hoặc môi trường thay đổi có thể ảnh hưởng đến kết quả. Không bỏ kiểm thử, xác minh nguồn tin, bảo mật hoặc cổng kiểm soát quan trọng chỉ để tiết kiệm token.
- Mặc định tối đa hai vòng tự sửa sau khi phát hiện lỗi; nếu vẫn chưa đạt, báo nguyên nhân, phần đã kiểm chứng và đề xuất bước tiếp theo. Báo cáo cuối ngắn gọn: đã làm gì, kết quả kiểm thử, vấn đề còn lại và quyết định cần người dùng đưa ra nếu có.

## Hợp đồng sản phẩm

- Reader dùng `public/wiki-reader/`, chỉ nhận kiến thức `contentType: "wiki"`. Không đưa lore/news cũ vào Reader. Bảo toàn tài khoản, Saved Words, ví dụ, lịch sử và SRS; không gán lại ID cho chủ đề khác.
- Bài mới: ba level A1–A2, B1–B2, C1–C2 có cùng số trang, kiến thức, điều kiện và ảnh tại từng vị trí. Bài mới cardFloorVersion 2 có 5–8 trang, không ép đủ số bằng ý lặp. Chọn số trang theo ý có chứng cứ và ảnh phù hợp trong [contract](docs/V3_CONTENT_UI_CONTRACT.md). Mỗi trang đóng góp ý mới và cùng dẫn ít nhất một đoạn nguồn hỗ trợ ý đó. Không chép ID để vượt kiểm tra.
- Có thể cải tiến Read và các màn hình liên quan. Giữ nền giấy, tiêu đề căn trái tự nhiên, cỡ chữ thống nhất theo viewport, ảnh đúng tỷ lệ, chú thích và chữ truy cập được phía trên pager. Vuốt ngang chuyển trang, dọc chuyển bài sau khi xử lý cuộn, không chặn tra từ. Kiểm tra cả Night.
- Mỗi trang cần ảnh thật khác nhau, có nguồn, tác giả, quyền tái sử dụng từng ảnh, liên kết giấy phép và chú thích đúng. Không nhận ảnh chưa giải mã, sơ đồ thay ảnh, ảnh ghê rợn hoặc chưa được kiểm chứng.
- Giữ kiểm tra nguồn, quyền, CEFR, từ điển, layout thật và duyệt độc lập bản cuối. Không coi kiểm tra tự động là bằng chứng tuyệt đối. Không dùng ngoại lệ CEFR của kho cũ cho bài mới.
- Chỉ dùng dịch vụ miễn phí đã xác nhận. Tính cả retry/vision; mặc định khóa cùng provider chia sẻ hạn mức. Tuân thủ Retry-After, dừng khi hết quota. Lỗi giới hạn ngày của Groq khóa model chung, không thử lại từng khóa. Tách số bài vượt gate máy khỏi số bài đủ phát hành và số đã ra production; không dùng bài biên tập tay để tính năng suất tự động.
- Thay kho: sao lưu và thử khôi phục catalog, queue, metadata và checkpoint; dựng staging riêng. Không chuyển kho, triển khai hoặc bật lịch khi staging trống, chưa có lượt thật đạt hoặc còn gate lỗi. Workflow thành công với 0 bài không chứng minh xuất bản thành công.

## Bản đồ mã và kiểm tra

- Giao diện & từ điển: `src/App.jsx`, `src/App.css`, `src/lib/`, `src/services/dictionaryService.js`. Kho đang đọc: `public/wiki-reader/manifest.json`, các shard JSON và `catalog-index-*.json`. Từ điển tĩnh: `public/dict/`.
- Ba pipeline nội dung:
  1. **Wiki Auto-Publish (kiểm tra trạng thái GitHub trước khi chạy):** `scripts/build_wiki_queue.mjs`, `scripts/publish_wiki_batch.mjs`, `scripts/wiki/`, `.github/workflows/saga-auto-publish.yml`.
  2. **Studio / External Import (thủ công):** `scripts/prepare_studio_batch.mjs`, `scripts/import_external_batch.mjs`.
  3. **News Discover (tạm ngưng / không có lịch chạy):** `scripts/discover-collect.mjs`, `scripts/discover-live-qa.mjs`, `scripts/discover-publish.mjs`, `scripts/discover/`.
- QA & chỉ mục: `scripts/build-reader-index.mjs`, `scripts/lore-verify.mjs`.
- Trước bàn giao chạy `npm test`, `node scripts/lore-verify.mjs`, `npm run lint`, `npm run build`, `git diff --check`; chạy Playwright Chromium/WebKit và ma trận mọi trang × ba level khi sửa Reader.
