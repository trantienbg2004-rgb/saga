# SAGA — hướng dẫn chung cho AI

SAGA (https://saga.id.vn/) giúp người học tiếng Anh đọc kiến thức thế giới và ôn từ.
React + Vite, JavaScript ESM, npm; điểm vào `src/main.jsx` → `src/App.jsx`.
Dùng quy tắc này cho mọi agent. Không cần plugin, tiến trình nền hay lịch sử chat.

## Bắt đầu đúng phạm vi

1. Xác định kết quả người dùng muốn, giới hạn, rủi ro và cách xác minh.
   Lỗi nhỏ biết vị trí: tới thẳng symbol và test. Không tự thêm tính năng.
2. Chọn **đúng phần** bộ nhớ dưới đây; không đọc cả thư mục tài liệu.
3. Tìm bằng `git ls-files`, `rg`; xem đoạn liên quan, nơi gọi, phụ thuộc trực tiếp và test.
   Với một module, dùng hàng tương ứng trong bản đồ để giới hạn khảo sát.
4. Mở rộng nếu chưa rõ nguyên nhân, có thay đổi liên module, kiến trúc, migration,
   pipeline, lỗi hệ thống, rủi ro dữ liệu/bảo mật, tài liệu sai hoặc yêu cầu đánh giá rộng.

| Khi nào đọc | Nguồn duy nhất cần cập nhật khi có thay đổi tương ứng |
| --- | --- |
| Tiếp tục, bị ngắt, đổi AI hoặc kết thúc giai đoạn | [Trạng thái bàn giao](docs/CURRENT_STATUS.md) |
| Chưa biết vị trí; thêm, bỏ, đổi tên hoặc di chuyển module/test | [Bản đồ mã](docs/PROJECT_MAP.md) |
| Trước khi sửa luồng đọc, xuất bản, kiến trúc hoặc dữ liệu | [Bối cảnh dài hạn](docs/SAGA_CONTEXT.md), chỉ phần liên quan |
| Cân nhắc hoặc xác nhận quyết định quan trọng | [Quyết định](docs/DECISIONS.md) |
| Chỉ khi làm nội dung, catalog, pipeline hoặc phát hành Wiki | [Tiến độ Wiki](docs/SAGA_WIKI_PROGRESS.md) |

## Git, quyền và an toàn

- Trước mỗi giai đoạn kiểm tra root, remote, nhánh, HEAD, `git status -sb`,
  `git diff --stat`, `git diff --cached --stat`, file mới và `origin/main` mới nhất.
  Fetch khi có thể; nếu không, nêu giới hạn. Dùng lại kết quả còn hiệu lực.
- Làm trên nhánh riêng. Ghi nhận thay đổi có sẵn; không tự stash, reset, force push,
  xóa dữ liệu, ghi đè hay chọn nguyên một phía khi xung đột. Báo nếu chưa rõ cách gộp.
- **Xin phép trước từng hành động** commit, push, tạo PR, merge, triển khai Cloudflare,
  chạy workflow phát hành, bật lịch hay hành động ngoài cần phê duyệt, kể cả với tài liệu.
  Quyền rõ ràng đã cấp đúng hành động và phạm vi thì không hỏi lại; không suy rộng.
- Không push thẳng `main` nếu chưa được duyệt rõ. Chỉ quy trình xuất bản được phép
  hoặc đợt phát hành đã duyệt được ghi catalog lên `main`; workflow không cấp quyền cho AI.
- Khi được phép, chỉ stage hunk thuộc nhiệm vụ; xem toàn bộ staged diff, các commit sẽ
  push và trigger CI/deploy. Kiểm tra SHA remote sau push. Không đồng nhất push với merge hay live.
- Không ghi bí mật, khóa API, thông tin cá nhân, staging report hoặc bài gốc scrape vào Git
  hay bộ nhớ. Không in giá trị secret; dùng kho bí mật của môi trường.

## Bất biến sản phẩm

- Reader chỉ nạp `contentType: "wiki"` từ `public/wiki-reader/`; không đưa lore/news cũ
  trở lại feed, không xóa kho lưu trữ hay shard đã phát hành.
- Ba bản độc lập A1–A2, B1–B2, C1–C2. Mục tiêu 5–6 trang điện thoại thông dụng;
  thích ứng khung nhìn, không cuộn dọc trong trang, mất chữ, trang một từ hoặc hàng trăm trang.
- Giữ nền giấy kem, vuốt ngang đổi trang, dọc đổi bài, đọc lại khi hết bài mới;
  bảo toàn Read, Words, Review, tra/lưu từ, lịch sử và tiến độ.
- **Khóa giao diện Read** (mốc `ec3fde94`): phải có đồng ý trước khi đổi bố cục,
  font, lề, ảnh hay khoảng cách, kể cả trong `src/App.css`, `src/App.jsx` và
  `src/styles/page-frame.css`. Ảnh riêng trên chữ, ảnh và chú thích căn giữa,
  cỡ chữ và line-height đồng đều mọi trang/cấp, giữ đúng văn bản và khoảng an toàn trên thanh trang.
- Không bịa nguồn, số liệu, trích dẫn. Giữ kiểm tra nguồn, quyền, độ trung thực, cấu trúc,
  từ điển, layout và cả `evaluateArticleCEFR` lẫn `evaluateAbsoluteCEFRGate`.
  Kiểm tra tự động không chứng minh mọi câu đúng; đối chiếu mẫu với nguồn trước khi mở rộng.
- Từng ảnh cần bằng chứng Wikimedia Commons (CC BY, CC BY-SA, CC0 hoặc Public Domain),
  tác giả, giấy phép và liên kết nguồn. Loại ảnh y khoa đồ họa/ghê rợn; không hạ cổng vì thiếu ảnh.
- Mục tiêu 0 đồng: giới hạn lượt gọi Gemini, chỉ xoay khóa miễn phí được phép trong hạn mức,
  dừng khi hết quota; không tự bật dịch vụ tính phí hay chạy thử xuất bản thật.

## Chi phí và chất lượng

- Ưu tiên sửa cục bộ, tái sử dụng API sẵn có; tránh dependency, abstraction hoặc refactor ngoài việc.
  Không cắt xử lý lỗi, kiểm định hay bảo mật để giảm token.
- Xem tên file trước diff. Không đọc lại phần không đổi, quét lịch sử, dependency, cache,
  binary, bundle, source map hay toàn bộ log mặc định. Với kho bài/từ điển: schema →
  manifest/metadata → thống kê → mẫu hoặc truy vấn đích, không đổ toàn bộ shard/index.
- Lọc log nhưng giữ mã thoát, lỗi và cảnh báo quan trọng. Chỉ dùng agent phụ khi được phép,
  có lợi rõ ràng và không điều tra trùng. Sau tối đa hai vòng tự sửa mặc định, nếu vẫn lỗi,
  dừng lặp, nêu nguyên nhân, phần đã xác minh và bước tiếp.
- Test mục tiêu trước, mở rộng theo ảnh hưởng. Trước bàn giao thay đổi sản phẩm chạy
  `npm test`, `node scripts/lore-verify.mjs`, `npm run lint`, `npm run build`, `git diff --check`.
  Kiểm tra desktop và điện thoại khi đổi UI. Bảo vệ dữ liệu chưa commit trước build.
  Chỉ tài liệu: kiểm tra đường dẫn, symbol, quy tắc, bí mật và diff; tránh build có thể ghi dữ liệu.
  Không chạy lại kiểm tra còn hiệu lực; không bỏ cổng bắt buộc.

## Tiếp tục, phục hồi và tự duy trì

- Với “làm tiếp”, đổi máy/AI hoặc sau gián đoạn: đọc trạng thái, so nhánh và mốc đã ghi
  với HEAD, `git diff --name-only <mốc> HEAD`, thay đổi local (kể cả untracked) và upstream.
  Nếu mốc không hợp lệ, kiểm tra trực tiếp file đích. Bỏ qua chênh lệch không liên quan.
- Đối chiếu diff liên quan để tìm việc chưa ghi, phân biệt đã xong/còn thiếu; không quy tác giả
  hay gán mọi sửa đổi cho phiên cuối. Nếu đủ căn cứ và quyền, tiếp tục mà không hỏi lại bối cảnh.
- Khi mâu thuẫn, kiểm tra nguồn, ngày, nhánh và phạm vi. Mã cho biết hành vi, Git cho biết
  phiên bản, website cho biết live, người dùng xác nhận yêu cầu. Sửa phần lỗi thời có chứng cứ;
  ghi rõ suy luận, điều chưa biết hoặc xung đột thay vì đoán.
- **AI tự cập nhật tài liệu cục bộ, không chờ nhắc hoặc xin phép lưu**. Sau mốc quan trọng,
  thay đổi chức năng/nghiệp vụ, lỗi lớn, phát hiện sai lệch, lúc bị chặn, trước khi kết thúc
  việc dài hoặc thu gọn ngữ cảnh nếu biết trước: xem lại Git, tách phần của mình, chọn hàng ở bảng.
- Đọc lại phần vừa được người khác sửa trước khi ghi. Tách nhiệm vụ đồng thời theo phạm vi,
  nhánh, thời điểm và trạng thái phát hành. Ghi mục tiêu, mốc Git trước commit tài liệu,
  file, kết quả test, local/remote/merge/live, trở ngại và bước tiếp theo có căn cứ.
- Chỉ sửa đoạn bị ảnh hưởng; chỉ đổi quy tắc chung khi được xác nhận. Việc nhỏ không đổi
  kiến thức thì bỏ qua. Không cập nhật chỉ vì timestamp, SHA của chính tài liệu hay vì vừa ghi nhớ.
  Gộp trùng, thay trạng thái cũ thay vì nối log; giữ quyết định, lịch sử quan trọng và mốc tra cứu.
- Cùng thư mục thấy bản local; worktree khác, máy khác và cloud có thể không thấy.
  Chưa có quyền Git thì giữ local và báo rõ. Markdown không tự chạy khi AI dừng.

## Hoàn thành

Đối chiếu yêu cầu với kết quả, test và diff thực tế; kiểm tra bộ nhớ và bàn giao nhất quán.
Trả lời ngắn bằng tiếng Việt: đã làm, bằng chứng kiểm thử, giới hạn, trạng thái đồng bộ
và quyết định còn cần. Không tuyên bố thành công khi chưa xác minh.
