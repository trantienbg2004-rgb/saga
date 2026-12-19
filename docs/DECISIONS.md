# SAGA — quyết định còn giá trị

Chỉ ghi lựa chọn quan trọng có căn cứ. Ngày kiểm chứng không phải ngày ra quyết định.
Khi thay thế, liên kết ID mới và giữ bản cũ với trạng thái Superseded hoặc Deprecated;
đề xuất chưa duyệt là Proposed. Không suy lý do lịch sử từ mã.

| ID / trạng thái | Vấn đề → quyết định | Căn cứ / lý do | Hệ quả và phạm vi | Tham chiếu |
| --- | --- | --- | --- | --- |
| D01 · Accepted | Nguồn cho Reader sau chuyển đổi → Wikipedia-first, không trộn feed News/Lore | Đặc tả thay mục tiêu chỉ đọc tin; ngày duyệt và lý do sâu hơn chưa xác minh | Kiểm tra nguồn ở cả catalog lẫn App; không coi script cũ là luồng đang phục vụ | [Mốc chuyển đổi](archive/SAGA_WIKI_HISTORY.md), [pool](../src/lib/continuousReader.js), [App](../src/App.jsx) |
| D02 · Accepted | Nguy cơ đổi hình thức Read ngoài yêu cầu → giữ khóa bố cục theo mốc `ec3fde94` | Ràng buộc sản phẩm đã ghi; không suy từ CSS rằng được phép thiết kế lại | Read, ảnh và phân trang: cần duyệt thay đổi và kiểm tra hình học | [Quy tắc gốc tại mốc kiểm tra](https://github.com/trantienbg2004-rgb/saga/blob/69b304d61e926aadc57047752b22be2de6878c7d/AGENTS.md), [test](../tests/e2e/read-geometric-invariants.spec.mjs) |
| D03 · Accepted · 2026-12-19 | Đổi AI hoặc hết phiên dễ mất việc → một hướng dẫn Markdown và bộ nhớ phân vai, AI tự lưu local | Yêu cầu người dùng: tránh phụ thuộc chat, plugin, quy tắc trùng và chi phí nạp lại | Mọi agent dùng cùng tài liệu; chia sẻ khác máy phụ thuộc đồng bộ được duyệt, không có tác vụ nền | [Quy trình](../AGENTS.md), [bàn giao](CURRENT_STATUS.md) |
