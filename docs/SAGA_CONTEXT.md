# SAGA — trạng thái V1 ngày 20/12/2026

## Mốc kiểm chứng

- [Website](https://saga.id.vn/) và [main c203170b](https://github.com/trantienbg2004-rgb/saga/commit/c203170b7e5cb6d2322b5d1cf16cb4d587f982ed) có cùng manifest contentHash `37a0709b3b95c35118c53b4923629226f2252b9126109ebdd94a4fe7f48cd6fa`. Kho có 117 bài wiki, 105 shard, 592 ảnh khác nhau và 1.776 trang tính cả ba level. Không xác nhận phiên bản JS chỉ từ manifest.
- Nhánh `feat/saga-v1-verified-20261220` chưa merge/deploy. Auto Wiki Publish đang `disabled_manually`; không coi cấu hình cron là bằng chứng lịch đang chạy. [Lượt cũ](https://github.com/trantienbg2004-rgb/saga/actions/runs/50396563293) dừng vì Wikimedia, ghi checkpoint nhưng thêm 0 bài.
- Sao lưu Git archive toàn bộ main, giải nén riêng, đối chiếu data (queue, 527 checkpoint, trạng thái) và public/wiki-reader bằng Git diff: khớp. Không bao gồm cache tạm trong GitHub Actions, tài khoản hoặc dữ liệu học cá nhân. Không thay catalog production.

## Mã và dữ liệu

- React/Vite: [App](../src/App.jsx), [layout](READER_LAYOUT_CONTRACT.md), [contract](V3_CONTENT_UI_CONTRACT.md). Đọc theo manifest và catalog index có phiên bản; không lấy tổng số shard làm số bài. Tra theo ngữ cảnh từ glossary và [từ điển tĩnh](../src/services/dictionaryService.js). Không gọi AI khi chạm từ. Cache theo câu trong bộ nhớ, không ghi câu vào cache tra cứu dài hạn. Bảo toàn kho từ và SRS, không đổi ID.
- [Workflow](../.github/workflows/saga-auto-publish.yml): queue → chuẩn bị nguồn và ảnh → [biên tập](../scripts/publish_wiki_batch.mjs) → CEFR, nguồn, quyền, từ điển và [gate chung](../scripts/lib/sharedPublishGate.mjs) → duyệt độc lập bản cuối → ghi catalog. Wikipedia và nguồn mở đủ quyền; News Discover không phải kho đang đọc. Studio/Inbox là đường nhập thủ công, không phải bằng chứng đã được duyệt độc lập.
- [Router](../scripts/lib/llmRouter.mjs): số khóa không chứng minh số project/organization. Không có số dư quota từ dashboard. Trần theo provider trong lượt không thay thế hạn mức thực. [Benchmark](../scripts/benchmark_engine_v2.mjs) dùng thư mục riêng, gọi thật khi có tài khoản miễn phí xác nhận. Không lưu log thô vào Git.
- Công cụ build-fresh-catalog cũ chỉ audit hoặc `--stage` vào thư mục tạm; không còn xóa public/wiki-reader bằng `--publish`. Không dùng staging cũ làm lối tắt bỏ qua gate V1.

## Kết quả nhánh, không phải production

- 640 kiểm thử đạt, build, lint (còn cảnh báo), lore-verify và diff check đạt. Benchmark từ điển 216 ca; quét 117 bài, 66.250 lượt, 169 cụm khác nhau, 439 cảnh báo cách diễn đạt theo mẫu. Đã kiểm tra trực quan Read, tra/lưu từ, Words, Review, Profile và Night. [QA trên 94022c2](https://github.com/trantienbg2004-rgb/saga/actions/runs/50573079068): 8/8 job ma trận (14.208 ô) và 9/9 job zero-scroll đạt. Job core có 75 ca đạt và một fixture không hợp lệ: ảnh bìa khác giữa các level và URL data bị chặn. Sau khi sửa riêng fixture để thử cả hai hướng qua URL HTTPS được chặn tại Playwright, toàn bộ file layout audit đạt 7/7 cục bộ. Không gọi lượt CI cũ là xanh. Hai cử chỉ Chromium mô phỏng 390×844: p95 khoảng 16,7 ms giữa các khung, có một khung quá 50 ms khi vuốt ngang. FCP mẫu cục bộ 428 ms (390×844), 244 ms (1440×900); không phải số liệu người dùng thực.
- `npm audit --omit=dev` báo 4 mục mức trung bình trong chuỗi Cheerio → css-what, không có high/critical. Không tự động hạ Cheerio về 0.22.0 theo đề xuất thay đổi major. Không đồng nghĩa đã duyệt nội dung từng ảnh. Chưa kiểm chứng thiết bị vật lý, tài khoản đồng bộ thật, độ hiểu và ghi nhớ của người học.
- Quét lại 117 bài: 117 đạt cổng CEFR tuyệt đối hiện hành (74 là số cặp ngoại lệ lịch sử trong file, không phải số lỗi hiện tại), 106 đạt cân bằng độ dài mới, 32 cùng dẫn một đoạn nguồn ở mọi vị trí; 27 đạt cả ba chỉ báo. Không coi 27 bài này là kho đã nghiệm thu. Thiếu giao nhau của dẫn chứng không tự chứng minh thông tin sai.
- Cùng Boomerang, Esperanto, Solar energy; mỗi dòng là một lượt thật, không đủ kết luận tối ưu hay tách ảnh hưởng biến thiên model. Token theo telemetry, không phải hóa đơn.

| Staging | Đạt | HTTP AI | Token | Giây | Kết quả |
| --- | ---: | ---: | ---: | ---: | --- |
| [Main](https://github.com/trantienbg2004-rgb/saga/actions/runs/50569936572) | 0 | 16 | 84.732 | 60,36 | budget_exhausted |
| [Bản đầu](https://github.com/trantienbg2004-rgb/saga/actions/runs/50569936572) | 0 | 17 | 91.032 | 58,74 | budget_exhausted |
| [Chờ cửa sổ RPM](https://github.com/trantienbg2004-rgb/saga/actions/runs/50572161572) | 0 | 17 | 130.173 | 124,25 | 1 loại ở vision, 2 ở chất lượng |
| [Single-pass](https://github.com/trantienbg2004-rgb/saga/actions/runs/50572620704) | 0 | 13 | 98.709 | 71,73 | 3 bị loại, có lỗi headline, độ dài, điều kiện và cân bằng |

## Tiếp nối V1 trên nhánh

- [QA e705a12](https://github.com/trantienbg2004-rgb/saga/actions/runs/50576895003): 18/18 job, 640 unit, 77 E2E, 8 ma trận và 9 zero-scroll. Tái hiện fixture cũ ở dòng 95/286: Reader từ chối dữ liệu, không phải mất từ khi hiển thị. [QA 30629c6](https://github.com/trantienbg2004-rgb/saga/actions/runs/50595282701) phát hiện nút Credits chen vào lời nhắc vuốt. Đã tách nút, giữ liên kết ghi công HTTP(S) và kiểm thử cũ.
- [Lượt gốc](https://github.com/trantienbg2004-rgb/saga/actions/runs/50572620704) không giữ log chi tiết theo trang. [Tái chạy](https://github.com/trantienbg2004-rgb/saga/actions/runs/50577072442): Boomerang C trang 2 tách nhầm hậu tố 14th, thiếu glossary và có suy diễn ngoài nguồn. Esperanto tiêu đề B/C, C trang 1/2/3/5 quá dài, A vượt từ khó, B trang 3 thiếu từ, C trang 2 lỗi từ điển. Solar energy B/C trang 2–7 thiếu từ, C trang 4–6 quá ngắn, sai cân bằng, từ chuyên môn và điều kiện. Không quy lỗi cho reviewer khi bản nháp chưa tới bước đó.
- Phân bổ lượt đánh giá để sửa được cả trang C cuối, tra cả glossary, giữ danh tính model khi nối checkpoint, tôn trọng Retry-After dùng chung, loại lỗi hậu tố số và tránh ghi xuyên liên kết dist. Reviewer bác là lỗi chất lượng, phản hồi thiếu vẫn chặn. Cache workflow lưu checkpoint theo phiên bản nguồn và ảnh; không chứng minh tự vận hành.
- [So sánh trên ba ứng viên](https://github.com/trantienbg2004-rgb/saga/actions/runs/50577484698): single-pass 0/3, 15 HTTP, 101.773 token ghi nhận, 58,10 s; blueprint + từng level 0/3, 19 HTTP, 102.763 token, 89,79 s (2 dừng ngân sách). Không có mẫu số để so hiệu suất mỗi bài đạt. [Sáu khóa](https://github.com/trantienbg2004-rgb/saga/actions/runs/50578347622) trả 200 cho danh sách model, không trả số dư quota; 6 GET metadata không tính là sinh bài.
- Bản biên tập riêng, không phải đầu ra tự động: [Boomerang và Solar energy](https://github.com/trantienbg2004-rgb/saga/actions/runs/50578248520), [Aluminium đã sửa chú thích và nguồn](https://github.com/trantienbg2004-rgb/saga/actions/runs/50595075203) ghi thành công vào staging cô lập. Gemini duyệt 45/45 ô. Không dùng bản Aluminium cũ dù reviewer duyệt: ba thỏi gồm nhôm, sắt và đồng. Esperanto và Bee không đủ ảnh qua vision. Sáu lượt biên tập gồm lỗi và bản bị thay: 22 HTTP AI, 136.145 token; cộng chẩn đoán và A/B là 70 HTTP AI, 431.293 token ghi nhận (65 lượt có số liệu; không bao gồm công biên tập). Không tính token chưa được trả là 0.
- [Bản biên tập đối chiếu sau cùng](https://github.com/trantienbg2004-rgb/saga/actions/runs/50596107781) đã rà nghĩa, dấu nháy, ảnh, chủ đề và ghi công. Cộng lượt này: 23 HTTP, 139.585 token ghi nhận cho luồng biên tập. Ba bài riêng, 720 ô trình duyệt và 6 kiểm tra khách; không tính là tự động. [CI ab3b453](https://github.com/trantienbg2004-rgb/saga/actions/runs/50595840637): 18/18 job, 645 unit, 77 E2E, 14.208 ô layout.

## Vòng tự động trên nhánh, chưa phát hành

- Dùng chế độ paired của benchmark để viết theo ý và ảnh đã xác minh, khóa nguồn và chú thích khi sửa. Phân biệt thử nghiệm này với mode auto của production. Trong Actions, SAGA_RESUME_STAGING=1 dùng cache riêng dưới RUNNER_TEMP/saga-staging theo mode. Không cache secret, không lấy cache thử nghiệm làm kho phát hành. Bản nháp được dùng lại theo nguồn, ảnh, phiên bản prompt, model và gate; vẫn phải duyệt lại. Quota, 429 hoặc Wikimedia pause: giữ checkpoint, chờ hết hạn, không xoay khóa để né giới hạn.
- [Windmill / Impala](https://github.com/trantienbg2004-rgb/saga/actions/runs/50626220269): 2/3 vượt cổng máy sau sửa tự động, 14 HTTP, 105.490 token. Không nghiệm thu: Windmill trang 1 và 5 lặp cơ chế, trang 3 đổi nghĩa sông đóng băng; Impala trang 3 thêm việc con non học nhảy, bản C có câu rườm rà. Indian cuisine bị chặn ảnh. Không dùng hai bài này để cutover.
- Nay so A/B/C cạnh nhau, đòi trích đoạn khác nhau theo trang khớp nguyên văn nguồn chung; không xem khớp chuỗi là chứng minh đúng nghĩa. Tối đa một lần sửa phản biện hẹp rồi kiểm lại toàn bộ. [Wine](https://github.com/trantienbg2004-rgb/saga/actions/runs/50626736354) bị bắt lỗi lặp tựa do gửi tựa vào từng ô: đã chuyển thành một tựa mỗi level. Antbird và Orchard vướng CEFR và chiều dài thật.
- Chặn quảng bá kho nếu chỉ có vài chủ đề hoặc một lượt thành công. Cần đủ bài độc lập để quan sát nhiều phiên đọc ở các nhóm chủ đề khác nhau, tỷ lệ duyệt qua nhiều lượt và kiểm tra thực tế trên người học. Khôi phục bằng bản archive đã so khớp trong thư mục riêng; giữ nguyên ID, không xóa trước kho đang phục vụ.

## Chặn phát hành

Ba bài staging không đủ căn cứ thay kho 117 bài. Chưa chứng minh chất lượng tự động ổn định, quota dự án, đồng bộ tài khoản thật, cutover, live publishing hoặc lịch chạy thật. Giữ nguyên main và lịch tắt. Không coi workflow thử nghiệm trên nhánh pilot là lịch sản xuất.
