# SAGA — bàn giao

## Ngữ cảnh V2 · docs/shared-ai-context · 2026-12-19

- Mốc trước sửa: `da0ec19507a4f94a04fa363820564b0ef5381db2` (V1, HEAD và remote nhánh tài liệu).
  `origin/main` ở `69b304d6`, chưa chứa V1. So lại ref, diff và file mới khi tiếp nhận.
- V2 cục bộ: [quy tắc](../AGENTS.md), [bản đồ](PROJECT_MAP.md), quyết định D01, tách lịch sử
  khỏi bối cảnh và Wiki, thêm đánh giá tĩnh. Không sửa sản phẩm. Xem `git status -sb` để xác định
  phần chưa chia sẻ; bản trên máy khác có thể thiếu cả thư mục archive.
- Đã truy CLI, caller và test; kiểm link, diff, 18 đường đọc tĩnh và bảo toàn nguyên văn hai khối lịch sử.
  Không chạy build, phát hành hoặc benchmark AI nhiều phiên.
  Chờ quyết định của người dùng về commit và push V2; không có quyền PR, merge hoặc deploy.

## Sản phẩm · main tại 69b304d6

- Cây mã trùng `386a1b10`. [QA Smoke Test](https://github.com/trantienbg2004-rgb/saga/actions/runs/50488598843)
  và Workers Builds đạt ở mốc này. Không phải kết quả kiểm thử V2.
- Lần kiểm tra live khi lập V1: [manifest](https://saga.id.vn/wiki-reader/manifest.json) có 117 bài,
  `contentHash` trùng Git (đầu `37a0709b3b95`); chưa suy ra SHA ứng dụng hiện phục vụ.

## Checkout khác · không tự gộp

- `fix/saga-cefr-headline-diagnostics-20261018` tại `6f87d963` còn sửa `docs/SAGA_CONTEXT.md`,
  `src/App.css`, `src/App.jsx`; chưa track `src/lib/contextualDictionary.js` và
  `scripts/test/contextual-dictionary.test.mjs`. Main có hai đường dẫn này; so nội dung trước khi tiếp tục.
- `feat/saga-v1-master-20261219` tại `386a1b10` còn sửa `docs/SAGA_CONTEXT.md`.
  Chưa xác minh công việc tiếp theo của các phiên đó.
