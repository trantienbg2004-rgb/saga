# SAGA — tiến độ Wiki

## Kiểm chứng 2026-12-19 · main tại `69b304d6`

- Reader đã dùng Wiki; số bài và đối chiếu live ở [bàn giao](CURRENT_STATUS.md).
- GitHub Actions API trả `disabled_manually` cho [Auto Wiki Publish](../.github/workflows/saga-auto-publish.yml).
  Cron trong YAML không chứng minh lịch đang chạy. Kiểm tra lại trạng thái remote khi tiếp nhận.
- [Rewrite](../.github/workflows/saga-rewrite-old-articles.yml) chạy thủ công và có đường ghi main.
  [Inbox](../.github/workflows/ingest-content-inbox.yml) nhận dispatch hoặc push JSON đúng đường dẫn ngoài main.
  Không bật lịch, chạy thử có chi phí hay phát hành khi chưa được duyệt. Quota thực chưa xác minh.
- Khi thay đổi pipeline/catalog, cập nhật mốc này bằng ref, kết quả cổng, số liệu thay đổi,
  giới hạn và việc còn lại. Xem [bản đồ](PROJECT_MAP.md) để tìm test và script.

[Lịch sử Wiki](archive/SAGA_WIKI_HISTORY.md) — chỉ tra khi cần truy nguyên.
