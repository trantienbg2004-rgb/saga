# SAGA — bàn giao hiện tại

**Kiểm tra 2026-12-19.** Mốc trước commit tài liệu: `69b304d61e926aadc57047752b22be2de6878c7d`
(`origin/main`, merge #85). So lại với HEAD và diff local trước khi tiếp tục; không dùng mốc này làm SHA triển khai mặc định.

## Hệ thống ngữ cảnh · docs/shared-ai-context

- Mục tiêu: dùng chung hướng dẫn, điều hướng, quyết định và checkpoint mà không thay đổi sản phẩm.
  Đã soạn [quy trình](../AGENTS.md), [bản đồ](PROJECT_MAP.md), [quyết định](DECISIONS.md)
  và tách ghi chú cũ khỏi [kiến trúc](SAGA_CONTEXT.md) và [tiến độ Wiki](SAGA_WIKI_PROGRESS.md).
- Phạm vi local: chỉ Markdown trong worktree riêng. Mốc trên **chưa chứa** bộ nhớ mới.
  Tra `git log -1 -- docs/CURRENT_STATUS.md` và đối chiếu ref remote để biết bản đã chia sẻ;
  không suy ra đã merge từ sự hiện diện của file. Không triển khai sản phẩm trong việc này.
- Kiểm tra tài liệu: đối chiếu đường dẫn, symbol, tình huống bàn giao và diff; không dùng
  build tái tạo index để kiểm Markdown. Chưa kiểm thử phiên Claude Code/Antigravity thực tế.
- Khi tiếp nhận: nếu cần đưa hướng dẫn vào nhánh mặc định, kiểm tra khác biệt mới,
  trạng thái CI/Cloudflare và quyền PR/merge trước. Không có nhiệm vụ sản phẩm mới được giao.

## Sản phẩm tại mốc đối chiếu

- GitHub: cây mã trùng `386a1b10`. [QA Smoke Test](https://github.com/trantienbg2004-rgb/saga/actions/runs/50488598843)
  và check Workers Builds của mốc đều thành công. Đây không phải test lại cho các thay đổi local.
- Production: [manifest live](https://saga.id.vn/wiki-reader/manifest.json) có `total=117`,
  `contentHash` trùng manifest Git tại mốc (tiền tố `37a0709b3b95`). Không chứng minh mọi trang,
  mọi thiết bị hay SHA JavaScript đang phục vụ. Lịch xuất bản: xem riêng tiến độ Wiki.

## Việc chưa đồng bộ ở checkout khác

- `fix/saga-cefr-headline-diagnostics-20261018` tại `6f87d963`: sửa `docs/SAGA_CONTEXT.md`,
  `src/App.css`, `src/App.jsx`; chưa track `src/lib/contextualDictionary.js` và
  `scripts/test/contextual-dictionary.test.mjs`. Không có staged. Nhánh này còn mô tả News.
  Main đã có hai đường dẫn từ điển; so nội dung trước khi tiếp tục, không chép đè hay tự gộp.
- `feat/saga-v1-master-20261219` tại `386a1b10` còn ghi chú local trong `docs/SAGA_CONTEXT.md`.
  Không đưa các chỉnh sửa này vào nhánh tài liệu. Chưa xác minh mục tiêu còn lại của các phiên đó.
