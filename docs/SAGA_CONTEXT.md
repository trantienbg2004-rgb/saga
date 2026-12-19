# Bối cảnh dự án SAGA

## Sản phẩm và kiến trúc

SAGA (https://saga.id.vn/) dành cho người học tiếng Anh qua kiến thức thế giới và ôn từ.
Bản đọc ngắn có ba bản CEFR độc lập, không chỉ ba cỡ chữ. Xem [bất biến và cổng bàn giao](../AGENTS.md),
[bản đồ mã và test](PROJECT_MAP.md) hoặc [trạng thái đã kiểm chứng](CURRENT_STATUS.md) theo nhiệm vụ.

- **Đọc:** React/Vite khởi tạo App. Catalog Wiki → kiểm manifest và phiên bản → chọn shard,
  loại nội dung không phải Wiki → nạp thêm theo lịch sử đọc. Nếu lần làm mới thất bại,
  `refreshCatalog` có thể giữ pool đã xác minh trước đó. Không dùng nhánh xử lý News cũ
  làm bằng chứng rằng Reader còn nhận tin.
- **Hiển thị:** App giữ state và ref, đo khung DOM rồi chia trang theo Level, ảnh và diện tích
  khả dụng; kiểm tra cả chuyển cấp trong lúc nạp thêm. Đừng suy ra `PageFrame` là điểm render
  chính chỉ từ tên component: bắt đầu ở `layoutPages` và JSX của App.
- **Học:** nút từ trong bài → glossary/cụm từ/lemma và shard tĩnh (Wiktionary, xem
  [ghi công](../public/dict/ATTRIBUTION.md)) → chọn nghĩa → Words tìm/lọc theo nghĩa đã lưu →
  Review xếp lịch bằng `ts-fsrs`. Không gộp mọi nghĩa chỉ vì trùng mặt chữ.
- **Lưu trữ:** IndexedDB lưu từ, tiến độ và lịch sử đọc; localStorage còn dùng cho tùy chọn,
  chuyển đổi dữ liệu cũ và dự phòng. Đồng bộ tài khoản có Firebase Auth/Firestore, hàng đợi và
  hợp nhất. Khi sửa phải xét khách, offline, đổi chủ tài khoản và khả năng khôi phục, không chỉ UI.
- **Biên tập:** giữ nguồn, phiên bản và ghi công cho nội dung chuyển thể từ English Wikipedia
  (CC BY-SA 4.0); giấy phép bài không cấp quyền cho ảnh. Xác minh nguồn khác độc lập.
  Đối chiếu ý và số liệu giữa nguồn với từng cấp, kiểm quyền ảnh, CEFR, từ điển, hợp đồng
  nội dung–UI và bố cục trước ghi. Dừng nếu thiếu chứng cứ hoặc hết ngân sách miễn phí.
- **Phát hành:** kiểm kho và index khớp manifest; phân biệt build Vite, kiểm tra GitHub,
  Cloudflare phục vụ assets và xác nhận live. Kiểm tra SHA, `contentHash` và hành vi đích,
  không coi build xanh là bằng chứng production. Xem [Wiki](SAGA_WIKI_PROGRESS.md) khi làm pipeline.

[Lịch sử Bối cảnh](archive/SAGA_CONTEXT_HISTORY.md) — chỉ tra khi cần truy nguyên.
