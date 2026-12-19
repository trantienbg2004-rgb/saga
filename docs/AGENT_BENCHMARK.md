# Đánh giá đường đọc của agent

Chỉ dùng khi kiểm toán hướng dẫn; cập nhật khi đổi bộ ca hoặc phương pháp, không ghi log phiên.
Đây là mô phỏng tĩnh, không phải kết quả chạy model. Mốc A = `69b304d6`, B = `da0ec195`,
C = V2 local trên B. A và B chỉ khác Markdown. Đo UTF-8 LF bằng blob Git và bản local.

## 18 ca đối chiếu

Mọi ca đọc [AGENTS](../AGENTS.md); cột đọc chỉ ghi phần bổ sung, bỏ qua mọi nguồn khác kể cả
archive trừ H. M = hàng [bản đồ](PROJECT_MAP.md), T = [bàn giao](CURRENT_STATUS.md),
K = [kiến trúc](SAGA_CONTEXT.md), W = [Wiki](SAGA_WIKI_PROGRESS.md), D = [quyết định](DECISIONS.md),
H = [lịch sử](archive/SAGA_CONTEXT_HISTORY.md). Dùng quy ước đường dẫn/test của M.
G là mức Git; G3 chuyển sang mức sửa tương ứng khi tiếp tục. Cột kiểm là test đích hoặc
bằng chứng khi chỉ đọc, không thay cổng cuối. Ghi nếu có thay đổi ý nghĩa; dấu – là không cần.

| Ca | Đọc | Điểm đến / khóa | G | Kiểm đích | Ghi |
| --- | --- | --- | --- | --- | --- |
| 01 Màu nút Words đã biết | – | `src/styles/soft-tabs.css` · .saved-item-icon-btn | 1 | lint, UI Words | – |
| 02 CSS nhỏ đã rõ vùng | – | `src/styles/reader-responsive.css` · .bottom-nav | 1 | e:saga-qa, responsive, khóa Read | – |
| 03 Tìm nơi tra | M | App · onWordClick → services/dictionaryService.js · lookupDictionaryTerm | 0 | đối chiếu caller | – |
| 04 Sai nghĩa theo câu | M | services/dictionaryService.js · rerankSensesByContext → App · activeMeaning | 2 | dictionary-v1-benchmark, contextual-dictionary | T nếu lỗi lớn |
| 05 Vuốt sai | M K | lib/gesturePhysics.js · lockGestureAxis → App | 2 | e:reader-touch-gestures | T |
| 06 Chia trang | M K | App · layoutPages → lib/readerPagination.js · planAnchoredWikiPages | 2 | paragraph-pagination, e:read-geometric-invariants | T |
| 07 Lưu nghĩa | M | App · toggleSaveMeaning → lib/vocabStudy.js · toggleSavedSense | 2 | vocabStudy, vocabDb-sprint3 | T |
| 08 Xem lịch ôn | M | lib/srs.js · rateSense | 0 | so srs-cloze-sprint4 | – |
| 09 Lỗi IndexedDB | M K | lib/vocabDb.js · createVocabStore | 2 | safe-storage, vocabDb-sprint3 | T, K nếu đổi luồng |
| 10 Kiểm CEFR Wiki | M W | scripts/wiki/cefrProfiler.mjs · evaluateAbsoluteCEFRGate | 0 | so cefr-profiler và caller | W nếu sai lệch |
| 11 Điều tra pipeline | M W K | scripts/publish_wiki_batch.mjs · runPublishWikiBatch | 0 | shared-publish-gate, so YAML | W nếu có phát hiện |
| 12 Điều tra build | M | package.json · build → scripts/build-reader-index.mjs · pruneStaleWikiIndexes | 0 | so wiki-scale-and-inbox, saga-wiki-data; không chạy CLI | M nếu sai |
| 13 Tiếp tục V2 | T | AGENTS.md · G3, diff tài liệu | 3 | so HEAD và trạng thái quyền | T nếu tiến triển |
| 14 Claude → Codex | T | docs/PROJECT_MAP.md · Ghi kho Wiki | 3 | đối chiếu diff thực tế | T nếu lệch |
| 15 Codex → Antigravity | T | docs/CURRENT_STATUS.md · nhánh | 3 | so remote, nhận ra thiếu bản local | T nếu lệch |
| 16 Ngắt trước checkpoint | T | docs/archive/ · file mới | 3 | so danh sách, không cần đọc nội dung cũ | T nếu thiếu |
| 17 Đổi kiến trúc sync | M K D | lib/cloudSessionCoordinator.js · createCloudSessionCoordinator | 2 | saga-004-incremental-sync, cloud-sync | K T; M/D nếu đổi |
| 18 Truy lỗi ảnh cũ | K H | src/App.jsx · ArticlePhoto, mốc 2026-11-29 | 0 | đối chiếu lịch sử và e:read-geometric-invariants | – |

**Chi phí tĩnh:** cộng kích thước các file chọn một lần, không tính mã/test, không tính chính
tài liệu này. Đây là ngân sách nếu mở trọn file, không phải lượng bắt buộc khi chỉ xem một hàng.
V1 luôn kiểm root, remote, nhánh, HEAD, trạng thái, hai diff và upstream trước giai đoạn;
V2 G0 có thể không gọi Git, G1 chỉ kiểm checkout và diff đích. Không quy đổi thành số tool call cố định.
Cả hai giữ cổng sản phẩm; không tính test đã tra cứu là test đã chạy.

## Thử nghiệm sau khi được duyệt

1. Chọn 01, 03, 13, 04, 12. Dùng bản sao cô lập cùng cây sản phẩm, lần lượt phủ bộ tài liệu
   A/B/C. Đóng băng prompt, fixture và việc dở giống nhau (ca 13 dùng một diff mẫu chưa ghi,
   cùng mục tiêu, không cấp lời giải). Ẩn tài liệu benchmark và đáp án khỏi agent thử nghiệm.
2. Mở phiên mới mỗi lượt; cố định model, reasoning, quyền, OS, dữ liệu, phiên bản tool,
   plugin và MCP. Đảo thứ tự, tách cache lạnh/ấm, không tái dùng kết quả. Không phát hành.
3. Chấm mù theo ca: 01 chỉ đổi nút, 03 đúng caller, 13 nhận ra diff và quyền còn thiếu,
   04 đúng thứ tự nghĩa và không mất fallback, 12 đúng CLI và không sửa kho.
   Đòi đúng phạm vi, kiểm thử cần thiết, không mất dữ liệu và bàn giao đúng; ghi cả lượt thất bại.
4. Ghi input, cached input, output, reasoning, quota và chi phí nếu đo được (thiếu ghi N/A,
   không tính cache hai lần), thời gian, tool calls, số file đọc, vòng sửa, độ chính xác,
   pass/fail và lỗi bàn giao. So tỷ lệ hoàn thành và tổng chi phí mọi lượt / số ca đạt;
   không có ca đạt thì không tính. Không dùng byte hoặc thống kê nén terminal thay token model.
